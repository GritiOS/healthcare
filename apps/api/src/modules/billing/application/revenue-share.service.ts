import { Injectable } from '@nestjs/common';
import type {
  RecordPayoutInput,
  RevenueSharePayout,
  RevenueShareRule,
  RevenueShareRuleInput,
  RevenueShareStatement,
} from '@hms/contracts';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { Errors } from '../../../platform/http';
import { SettingsService } from '../../../platform/settings';
import { proportion, shareAmount } from '../domain/rules';
import {
  BillLineRow,
  BillRow,
  ChargeRow,
  revenueShareAccruals,
  RevenueSharePayoutRow,
  revenueSharePayouts,
  RevenueShareRuleRow,
  revenueShareRules,
} from '../infrastructure/schema';
import { BillingSource } from './billing-source';
import { actorId, CashDay } from './cash-day';

/**
 * Doctor revenue share (AG, R13-11): rules, accruals stored at billing and reversed by credit notes and
 * cancellations (BL-07), statements and payouts. Billed basis only.
 */
@Injectable()
export class RevenueShareService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly entitlements: EntitlementService,
    private readonly source: BillingSource,
    private readonly cashDay: CashDay,
    private readonly settings: SettingsService,
  ) {}

  private async assertOrg(db: Db, tenantId: string, permission: string) {
    const chain = await this.access.chain(db, 'organization', tenantId);
    if (!chain) throw Errors.notFound('Organization');
    this.access.assert(permission, chain, 'Organization');
  }

  private async assertHospital(db: Db, hospitalId: string, permission: string) {
    const chain = await this.access.chain(db, 'hospital', hospitalId);
    if (!chain) throw Errors.notFound('Hospital');
    this.access.assert(permission, chain, 'Hospital');
  }

  // ------------------------------------------------------------------------------------------------ rules
  async describeRules(db: Db, rows: RevenueShareRuleRow[]): Promise<RevenueShareRule[]> {
    const [doctors, services, categories] = await Promise.all([
      this.source.members(
        db,
        rows.map((r) => r.doctorId),
      ),
      this.source.serviceRefs(db, [...new Set(rows.flatMap((r) => (r.serviceId ? [r.serviceId] : [])))]),
      this.source.categoryNames(db, [...new Set(rows.flatMap((r) => (r.categoryId ? [r.categoryId] : [])))]),
    ]);
    return rows.map((r) => ({
      id: r.id,
      doctor: { id: r.doctorId, name: doctors.get(r.doctorId) ?? '' },
      service: r.serviceId
        ? { id: r.serviceId, ...(services.get(r.serviceId) ?? { code: '', name: '' }) }
        : null,
      category: r.categoryId ? { id: r.categoryId, name: categories.get(r.categoryId) ?? '' } : null,
      basis: r.basis,
      percentBp: r.percentBp,
      amountMinor: r.amountMinor,
      effectiveFrom: r.effectiveFrom,
      effectiveTo: r.effectiveTo,
      version: r.version,
    }));
  }

  async listRules(db: Db, tenantId: string, doctorId?: string) {
    await this.assertOrg(db, tenantId, 'revenue_share:manage');
    const rows = await db
      .select()
      .from(revenueShareRules)
      .where(doctorId ? eq(revenueShareRules.doctorId, doctorId) : undefined)
      .orderBy(asc(revenueShareRules.doctorId), desc(revenueShareRules.effectiveFrom))
      .limit(1000);
    return { data: await this.describeRules(db, rows) };
  }

  private async validateRule(db: Db, input: RevenueShareRuleInput) {
    if (!(await this.source.isMember(db, input.doctorId)))
      throw Errors.validation([{ field: 'doctorId', code: 'not_found', message: 'Staff member not found.' }]);
    if (input.serviceId && !(await this.source.service(db, input.serviceId)))
      throw Errors.validation([{ field: 'serviceId', code: 'not_found', message: 'Service not found.' }]);
    if (input.categoryId && !(await this.source.categoryNames(db, [input.categoryId])).size)
      throw Errors.validation([{ field: 'categoryId', code: 'not_found', message: 'Category not found.' }]);
  }

  private values(input: RevenueShareRuleInput) {
    return {
      doctorId: input.doctorId,
      serviceId: input.serviceId,
      categoryId: input.categoryId,
      basis: input.basis,
      percentBp: input.basis === 'percent' ? input.percentBp : null,
      amountMinor: input.basis === 'fixed' ? input.amountMinor : null,
      effectiveFrom: input.effectiveFrom,
      effectiveTo: input.effectiveTo,
    };
  }

  async createRule(db: Db, tenantId: string, input: RevenueShareRuleInput): Promise<RevenueShareRule> {
    await this.assertOrg(db, tenantId, 'revenue_share:manage');
    await this.entitlements.assertFeature(db, tenantId, 'revenue_share');
    await this.validateRule(db, input);
    const actor = actorId();
    const [row] = await db
      .insert(revenueShareRules)
      .values({ id: newId(), tenantId, ...this.values(input), createdBy: actor, updatedBy: actor })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'revenue_share_rule.created',
      resourceType: 'revenue_share_rule',
      resourceId: row!.id,
      changes: this.values(input),
    });
    return (await this.describeRules(db, [row!]))[0]!;
  }

  /** Rule changes apply to bills issued afterwards; stored accruals never change (BL-07). */
  async updateRule(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: RevenueShareRuleInput,
  ): Promise<RevenueShareRule> {
    await this.assertOrg(db, tenantId, 'revenue_share:manage');
    await this.entitlements.assertFeature(db, tenantId, 'revenue_share');
    const [before] = await db.select().from(revenueShareRules).where(eq(revenueShareRules.id, id));
    if (!before) throw Errors.notFound('Rule');
    await this.validateRule(db, input);
    const [row] = await db
      .update(revenueShareRules)
      .set({
        ...this.values(input),
        version: sql`${revenueShareRules.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(revenueShareRules.id, id), eq(revenueShareRules.version, version)))
      .returning();
    if (!row) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'revenue_share_rule.updated',
      resourceType: 'revenue_share_rule',
      resourceId: id,
      changes: { before: this.values({ ...before } as RevenueShareRuleInput), after: this.values(input) },
    });
    return (await this.describeRules(db, [row]))[0]!;
  }

  // ------------------------------------------------------------------------------------------------ accruals
  /**
   * Stores the shares of a newly issued bill (R13-11). The most specific rule in force on the bill's date wins:
   * service, then category, then all services; among equals the latest start. System action.
   */
  async accrueBill(
    db: Db,
    tenantId: string,
    bill: BillRow,
    lines: BillLineRow[],
    chargeRows: ChargeRow[],
  ): Promise<number> {
    const byCharge = new Map(chargeRows.map((c) => [c.id, c]));
    const attributed = lines.filter((l) => byCharge.get(l.chargeId)?.doctorMembershipId);
    if (!attributed.length) return 0;
    if (!(await this.entitlements.isFeatureEnabled(db, tenantId, 'revenue_share'))) return 0;
    const date = await this.cashDay.dateOf(db, tenantId, bill.branchId, bill.issuedAt);
    const doctors = [...new Set(attributed.map((l) => byCharge.get(l.chargeId)!.doctorMembershipId!))];
    const rules = await db
      .select()
      .from(revenueShareRules)
      .where(
        and(
          inArray(revenueShareRules.doctorId, doctors),
          sql`${revenueShareRules.effectiveFrom} <= ${date}::date`,
          sql`(${revenueShareRules.effectiveTo} IS NULL OR ${revenueShareRules.effectiveTo} >= ${date}::date)`,
        ),
      );
    if (!rules.length) return 0;
    const categories = await this.source.serviceCategories(db, [
      ...new Set(attributed.map((l) => byCharge.get(l.chargeId)!.serviceId)),
    ]);
    const rows: (typeof revenueShareAccruals.$inferInsert)[] = [];
    for (const line of attributed) {
      const charge = byCharge.get(line.chargeId)!;
      const category = categories.get(charge.serviceId);
      const rank = (r: RevenueShareRuleRow) =>
        r.serviceId
          ? r.serviceId === charge.serviceId
            ? 3
            : 0
          : r.categoryId
            ? r.categoryId === category
              ? 2
              : 0
            : 1;
      const rule = rules
        .filter((r) => r.doctorId === charge.doctorMembershipId && rank(r) > 0)
        .sort((a, b) => rank(b) - rank(a) || b.effectiveFrom.localeCompare(a.effectiveFrom))[0];
      if (!rule) continue;
      const amount = shareAmount(rule, line);
      if (amount <= 0) continue;
      rows.push({
        id: newId(),
        tenantId,
        doctorId: charge.doctorMembershipId!,
        hospitalId: bill.hospitalId,
        branchId: bill.branchId,
        billId: bill.id,
        billLineId: line.id,
        ruleId: rule.id,
        baseMinor: line.amountMinor,
        amountMinor: amount,
        accruedAt: bill.issuedAt,
        createdBy: actorId(),
      });
    }
    if (rows.length) await db.insert(revenueShareAccruals).values(rows);
    return rows.length;
  }

  /**
   * Reverses shares for credited lines (BL-07): in proportion to the value credited, or the whole remainder when
   * the line is fully credited. `credited` holds the value credited now and whether the line is now fully credited.
   */
  async reverseForCredit(
    db: Db,
    tenantId: string,
    creditNoteId: string,
    credited: { line: BillLineRow; amountMinor: number; full: boolean }[],
  ): Promise<void> {
    if (!credited.length) return;
    const existing = await db
      .select()
      .from(revenueShareAccruals)
      .where(
        inArray(
          revenueShareAccruals.billLineId,
          credited.map((c) => c.line.id),
        ),
      );
    const rows: (typeof revenueShareAccruals.$inferInsert)[] = [];
    for (const c of credited) {
      const mine = existing.filter((a) => a.billLineId === c.line.id);
      const byRule = new Map<string, typeof mine>();
      for (const a of mine) byRule.set(a.ruleId, [...(byRule.get(a.ruleId) ?? []), a]);
      for (const [ruleId, list] of byRule) {
        const original = list
          .filter((a) => !a.creditNoteId && a.amountMinor > 0)
          .reduce((s, a) => s + a.amountMinor, 0);
        const net = list.reduce((s, a) => s + a.amountMinor, 0);
        if (net <= 0) continue;
        const back = c.full ? net : Math.min(net, proportion(original, c.amountMinor, c.line.amountMinor));
        if (back <= 0) continue;
        const first = list[0]!;
        rows.push({
          id: newId(),
          tenantId,
          doctorId: first.doctorId,
          hospitalId: first.hospitalId,
          branchId: first.branchId,
          billId: first.billId,
          billLineId: c.line.id,
          creditNoteId,
          ruleId,
          baseMinor: -c.amountMinor,
          amountMinor: -back,
          createdBy: actorId(),
        });
      }
    }
    if (rows.length) await db.insert(revenueShareAccruals).values(rows);
  }

  /** Undoes the reversal of a cancelled credit note with opposite rows. */
  async restoreForCancelledCredit(db: Db, tenantId: string, creditNoteId: string): Promise<void> {
    const list = await db
      .select()
      .from(revenueShareAccruals)
      .where(
        and(
          eq(revenueShareAccruals.creditNoteId, creditNoteId),
          sql`${revenueShareAccruals.amountMinor} < 0`,
        ),
      );
    if (!list.length) return;
    await db.insert(revenueShareAccruals).values(
      list.map((a) => ({
        id: newId(),
        tenantId,
        doctorId: a.doctorId,
        hospitalId: a.hospitalId,
        branchId: a.branchId,
        billId: a.billId,
        billLineId: a.billLineId,
        creditNoteId,
        ruleId: a.ruleId,
        baseMinor: -a.baseMinor,
        amountMinor: -a.amountMinor,
        createdBy: actorId(),
      })),
    );
  }

  /** Reverses everything left on a cancelled bill. */
  async reverseBill(db: Db, tenantId: string, billId: string): Promise<void> {
    const list = await db.select().from(revenueShareAccruals).where(eq(revenueShareAccruals.billId, billId));
    const groups = new Map<string, typeof list>();
    for (const a of list)
      groups.set(`${a.billLineId}|${a.ruleId}`, [...(groups.get(`${a.billLineId}|${a.ruleId}`) ?? []), a]);
    const rows: (typeof revenueShareAccruals.$inferInsert)[] = [];
    for (const g of groups.values()) {
      const net = g.reduce((s, a) => s + a.amountMinor, 0);
      if (net === 0) continue;
      const a = g[0]!;
      rows.push({
        id: newId(),
        tenantId,
        doctorId: a.doctorId,
        hospitalId: a.hospitalId,
        branchId: a.branchId,
        billId,
        billLineId: a.billLineId,
        ruleId: a.ruleId,
        baseMinor: -g.reduce((s, x) => s + x.baseMinor, 0),
        amountMinor: -net,
        createdBy: actorId(),
      });
    }
    if (rows.length) await db.insert(revenueShareAccruals).values(rows);
  }

  // ------------------------------------------------------------------------------------------------ statements
  private describePayouts(rows: RevenueSharePayoutRow[], names: Map<string, string>): RevenueSharePayout[] {
    return rows.map((p) => ({
      id: p.id,
      doctor: { id: p.doctorId, name: names.get(p.doctorId) ?? '' },
      hospitalId: p.hospitalId,
      periodFrom: p.periodFrom,
      periodTo: p.periodTo,
      amountMinor: p.amountMinor,
      mode: p.mode,
      reference: p.reference,
      note: p.note,
      paidAt: p.paidAt.toISOString(),
      status: p.status,
      voidReason: p.voidReason,
      version: p.version,
    }));
  }

  /** Statement of one doctor for a period, from stored accruals (dates in the organization's time zone). */
  async statement(
    db: Db,
    tenantId: string,
    q: { doctorId: string; from: string; to: string },
    own = false,
  ): Promise<RevenueShareStatement> {
    if (!own) await this.assertOrg(db, tenantId, 'revenue_share:manage');
    if (q.to < q.from)
      throw Errors.validation([{ field: 'to', code: 'range', message: 'The end is before the start.' }]);
    const tz = await this.orgTimeZone(db, tenantId);
    const day = (col: unknown) => sql`(${col} AT TIME ZONE ${tz})::date`;
    const lines = await db.execute<{
      accrued_at: Date;
      bill_number: string;
      credit_note_number: string | null;
      patient_uhid: string;
      description: string;
      base_minor: string;
      amount_minor: string;
    }>(sql`SELECT a.accrued_at, b.number AS bill_number, cn.number AS credit_note_number, b.patient_uhid,
                  l.description, a.base_minor, a.amount_minor
             FROM app.revenue_share_accruals a
             JOIN app.bills b ON b.id = a.bill_id
             JOIN app.bill_lines l ON l.id = a.bill_line_id
             LEFT JOIN app.credit_notes cn ON cn.id = a.credit_note_id
            WHERE a.doctor_id = ${q.doctorId}
              AND ${day(sql`a.accrued_at`)} BETWEEN ${q.from}::date AND ${q.to}::date
            ORDER BY a.accrued_at, b.number LIMIT 5000`);
    const totals = await db.execute<{ accrued: string; paid: string }>(sql`SELECT
        (SELECT coalesce(sum(amount_minor), 0) FROM app.revenue_share_accruals
          WHERE doctor_id = ${q.doctorId} AND ${day(sql`accrued_at`)} <= ${q.to}::date) AS accrued,
        (SELECT coalesce(sum(amount_minor), 0) FROM app.revenue_share_payouts
          WHERE doctor_id = ${q.doctorId} AND status = 'paid' AND period_from <= ${q.to}::date) AS paid`);
    const payouts = await db
      .select()
      .from(revenueSharePayouts)
      .where(
        and(
          eq(revenueSharePayouts.doctorId, q.doctorId),
          sql`${revenueSharePayouts.periodFrom} <= ${q.to}::date AND ${revenueSharePayouts.periodTo} >= ${q.from}::date`,
        ),
      )
      .orderBy(asc(revenueSharePayouts.paidAt));
    const names = await this.source.members(db, [q.doctorId]);
    const data = lines.rows.map((r) => ({
      accruedAt: new Date(r.accrued_at).toISOString(),
      billNumber: r.bill_number,
      creditNoteNumber: r.credit_note_number,
      patientUhid: r.patient_uhid,
      description: r.description,
      baseMinor: Number(r.base_minor),
      amountMinor: Number(r.amount_minor),
    }));
    const t = totals.rows[0]!;
    return {
      doctor: { id: q.doctorId, name: names.get(q.doctorId) ?? '' },
      from: q.from,
      to: q.to,
      lines: data,
      accruedMinor: data.reduce((s, l) => s + l.amountMinor, 0),
      payouts: this.describePayouts(payouts, names),
      paidMinor: payouts.filter((p) => p.status === 'paid').reduce((s, p) => s + p.amountMinor, 0),
      balanceMinor: Number(t.accrued) - Number(t.paid),
    };
  }

  /** A doctor's own statement (`revenue_share:view_own`, checked by the controller). */
  ownStatement(db: Db, tenantId: string, q: { from: string; to: string }) {
    const me = RequestContextStore.get()?.membershipId;
    if (!me) throw Errors.permissionDenied();
    return this.statement(db, tenantId, { doctorId: me, ...q }, true);
  }

  private orgTimeZone(db: Db, tenantId: string): Promise<string> {
    return this.settings.value<string>(db, tenantId, 'general.timeZone', {
      scopeType: 'organization',
      scopeId: tenantId,
    });
  }

  // ------------------------------------------------------------------------------------------------ payouts
  async recordPayout(db: Db, tenantId: string, input: RecordPayoutInput): Promise<RevenueSharePayout> {
    await this.assertHospital(db, input.hospitalId, 'revenue_share:manage');
    if (!(await this.source.isMember(db, input.doctorId)))
      throw Errors.validation([{ field: 'doctorId', code: 'not_found', message: 'Staff member not found.' }]);
    const actor = actorId();
    const [row] = await db
      .insert(revenueSharePayouts)
      .values({
        id: newId(),
        tenantId,
        doctorId: input.doctorId,
        hospitalId: input.hospitalId,
        periodFrom: input.periodFrom,
        periodTo: input.periodTo,
        amountMinor: input.amountMinor,
        mode: input.mode,
        reference: input.reference ?? null,
        note: input.note ?? null,
        paidBy: actor,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'revenue_share_payout.recorded',
      resourceType: 'revenue_share_payout',
      resourceId: row!.id,
      changes: {
        doctorId: input.doctorId,
        amountMinor: input.amountMinor,
        from: input.periodFrom,
        to: input.periodTo,
      },
    });
    return this.describePayouts([row!], await this.source.members(db, [input.doctorId]))[0]!;
  }

  async voidPayout(db: Db, tenantId: string, id: string, reason: string): Promise<RevenueSharePayout> {
    const [p] = await db.select().from(revenueSharePayouts).where(eq(revenueSharePayouts.id, id));
    if (!p) throw Errors.notFound('Payout');
    await this.assertHospital(db, p.hospitalId, 'revenue_share:manage');
    if (p.status !== 'paid') throw Errors.invalidTransition('This payout is already void.');
    const now = new Date();
    const [row] = await db
      .update(revenueSharePayouts)
      .set({
        status: 'voided',
        voidReason: reason,
        voidedAt: now,
        voidedBy: actorId(),
        version: sql`${revenueSharePayouts.version} + 1`,
        updatedAt: now,
        updatedBy: actorId(),
      })
      .where(and(eq(revenueSharePayouts.id, id), eq(revenueSharePayouts.status, 'paid')))
      .returning();
    if (!row) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'revenue_share_payout.voided',
      resourceType: 'revenue_share_payout',
      resourceId: id,
      reason,
      changes: { amountMinor: p.amountMinor },
    });
    return this.describePayouts([row], await this.source.members(db, [p.doctorId]))[0]!;
  }
}
