import { Injectable } from '@nestjs/common';
import type {
  Claim,
  ClaimStatus,
  ClaimSummary,
  CreateClaimInput,
  InsuranceStepInput,
  SettleClaimInput,
} from '@hms/contracts';
import { and, asc, desc, eq, inArray, ne, SQL } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import { BillsService, CashDay } from '../../billing';
import {
  claimBills,
  ClaimEventKind,
  claimEvents,
  ClaimRow,
  claims,
  claimSettlements,
  insuranceDocuments,
} from '../infrastructure/schema';
import { actorId, iso, uniq } from './insurance-source';
import { InsuranceContext } from './preauth.service';

const rupees = (minor: number) => (minor / 100).toFixed(2);
const DAY = 86_400_000;

/**
 * Claims (R15-7) and their settlement (R15-8). A claim is made from the issued bills of a visit with an open payer
 * share for the coverage; settlement entries are insert-only and become payer payments, TDS, amounts moved to the
 * patient or written off on those bills, oldest first (IN-03).
 */
@Injectable()
export class ClaimsService {
  constructor(
    private readonly audit: AuditService,
    private readonly numbers: DocumentNumberService,
    private readonly bills: BillsService,
    private readonly cashDay: CashDay,
    private readonly ctx: InsuranceContext,
  ) {}

  private closed(r: ClaimRow) {
    return r.settledAt !== null || r.status === 'cancelled';
  }

  async summaries(db: Db, rows: ClaimRow[]): Promise<ClaimSummary[]> {
    const [visits, patients, coverages, payerRefs] = await Promise.all([
      this.ctx.source.encounters(db, uniq(rows.map((r) => r.encounterId))),
      this.ctx.source.patients(db, uniq(rows.map((r) => r.patientId))),
      this.ctx.source.coverages(db, uniq(rows.map((r) => r.coverageId))),
      this.ctx.payerRefs(db, uniq(rows.map((r) => r.payerId))),
    ]);
    const now = Date.now();
    return rows.map((r) => {
      const c = coverages.get(r.coverageId);
      const p = payerRefs.get(r.payerId);
      const outstanding = this.closed(r)
        ? 0
        : r.claimedMinor - r.receivedMinor - r.tdsMinor - r.disallowedMinor;
      return {
        id: r.id,
        number: r.number,
        branchId: r.branchId,
        encounter: visits.get(r.encounterId) ?? { id: r.encounterId, number: '', type: '', status: '' },
        patient: patients.get(r.patientId) ?? { id: r.patientId, name: '', uhid: '' },
        coverage: {
          id: r.coverageId,
          planName: c?.planName ?? null,
          policyNumber: c?.policyNumber ?? null,
          memberId: c?.memberId ?? null,
        },
        payer: p?.payer ?? { id: r.payerId, code: '', name: '', kind: 'insurer' },
        tpa: p?.tpa ?? null,
        status: r.status,
        claimedMinor: r.claimedMinor,
        receivedMinor: r.receivedMinor,
        tdsMinor: r.tdsMinor,
        disallowedMinor: r.disallowedMinor,
        outstandingMinor: outstanding,
        payerReference: r.payerReference,
        submittedAt: iso(r.submittedAt),
        settledAt: iso(r.settledAt),
        daysOutstanding:
          r.submittedAt && outstanding > 0 ? Math.floor((now - r.submittedAt.getTime()) / DAY) : null,
        cancelReason: r.cancelReason,
        createdAt: r.createdAt.toISOString(),
        version: r.version,
      };
    });
  }

  private async detail(db: Db, row: ClaimRow): Promise<Claim> {
    const [summary] = await this.summaries(db, [row]);
    const [links, settlements, events, documents] = await Promise.all([
      db.select().from(claimBills).where(eq(claimBills.claimId, row.id)),
      db
        .select()
        .from(claimSettlements)
        .where(eq(claimSettlements.claimId, row.id))
        .orderBy(asc(claimSettlements.recordedAt)),
      db
        .select()
        .from(claimEvents)
        .where(eq(claimEvents.claimId, row.id))
        .orderBy(asc(claimEvents.recordedAt)),
      this.ctx.documents(db, eq(insuranceDocuments.claimId, row.id)),
    ]);
    const billRows = await this.bills.rows(
      db,
      links.map((l) => l.billId),
    );
    const added = new Map(links.map((l) => [l.billId, l.amountMinor]));
    const users = await this.ctx.source.userNames(db, uniq(settlements.map((s) => s.recordedBy)));
    return {
      ...summary!,
      bills: billRows.map((b) => ({
        billId: b.id,
        number: b.number,
        issuedAt: b.issuedAt.toISOString(),
        status: b.status,
        amountMinor: added.get(b.id) ?? 0,
        payerMinor: b.payerMinor,
        payerPaidMinor: b.payerPaidMinor,
        payerTdsMinor: b.payerTdsMinor,
        payerMovedMinor: b.payerMovedMinor,
        payerWrittenOffMinor: b.payerWrittenOffMinor,
        payerBalanceMinor: this.bills.payerBalance(b),
      })),
      settlements: settlements.map((s) => ({
        id: s.id,
        receivedMinor: s.receivedMinor,
        tdsMinor: s.tdsMinor,
        disallowedMinor: s.disallowedMinor,
        disallowedAction: s.disallowedAction,
        reason: s.reason,
        payerReference: s.payerReference,
        settledOn: s.settledOn,
        recordedAt: s.recordedAt.toISOString(),
        recordedBy: s.recordedBy ? { id: s.recordedBy, name: users.get(s.recordedBy) ?? '' } : null,
      })),
      events: await this.ctx.events(db, events),
      documents,
    };
  }

  async list(db: Db, q: { branchId: string; status?: ClaimStatus; payerId?: string; encounterId?: string }) {
    await this.ctx.assertBranch(db, q.branchId, 'insurance:view');
    const where: SQL[] = [eq(claims.branchId, q.branchId)];
    if (q.status) where.push(eq(claims.status, q.status));
    if (q.payerId) where.push(eq(claims.payerId, q.payerId));
    if (q.encounterId) where.push(eq(claims.encounterId, q.encounterId));
    const rows = await db
      .select()
      .from(claims)
      .where(and(...where))
      .orderBy(desc(claims.createdAt))
      .limit(500);
    return { data: await this.summaries(db, rows) };
  }

  async forVisit(db: Db, encounterId: string) {
    const rows = await db
      .select()
      .from(claims)
      .where(eq(claims.encounterId, encounterId))
      .orderBy(asc(claims.createdAt));
    return this.summaries(db, rows);
  }

  private async load(db: Db, id: string, permission: string, lock = false): Promise<ClaimRow> {
    const q = db.select().from(claims).where(eq(claims.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw Errors.notFound('Claim');
    await this.ctx.assertBranch(db, row.branchId, permission);
    return row;
  }

  async get(db: Db, id: string) {
    return this.detail(db, await this.load(db, id, 'insurance:view'));
  }

  private async event(
    db: Db,
    tenantId: string,
    row: ClaimRow,
    kind: ClaimEventKind,
    extra: { amountMinor?: number | null; payerReference?: string | null; note?: string | null } = {},
  ) {
    await db.insert(claimEvents).values({
      id: newId(),
      tenantId,
      claimId: row.id,
      kind,
      status: row.status,
      amountMinor: extra.amountMinor ?? null,
      payerReference: extra.payerReference ?? null,
      note: extra.note || null,
      recordedBy: actorId(),
    });
    await this.audit.record(db, {
      tenantId,
      action: `claim.${kind}`,
      resourceType: 'claim',
      resourceId: row.id,
      branchId: row.branchId,
      changes: {
        number: row.number,
        status: row.status,
        ...(extra.amountMinor != null ? { amountMinor: extra.amountMinor } : {}),
      },
    });
  }

  private async save(db: Db, row: ClaimRow, version: number, patch: Partial<ClaimRow>) {
    if (row.version !== version) throw Errors.versionMismatch();
    const [after] = await db
      .update(claims)
      .set({ ...patch, version: version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(claims.id, row.id), eq(claims.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    return after;
  }

  /** Bills of the visit and coverage with an open payer share that are in no other live claim. */
  private async openBills(db: Db, encounterId: string, coverageId: string, claimId: string | null) {
    const all = (await this.bills.payerBills(db, encounterId, coverageId)).filter((b) => b.payerBalance > 0);
    if (!all.length) return [];
    const taken = await db
      .select({ billId: claimBills.billId })
      .from(claimBills)
      .innerJoin(claims, eq(claims.id, claimBills.claimId))
      .where(
        and(
          inArray(
            claimBills.billId,
            all.map((b) => b.row.id),
          ),
          ne(claims.status, 'cancelled'),
          claimId ? ne(claims.id, claimId) : undefined,
        ),
      );
    const own = claimId
      ? await db.select({ billId: claimBills.billId }).from(claimBills).where(eq(claimBills.claimId, claimId))
      : [];
    const used = new Set([...taken, ...own].map((t) => t.billId));
    return all.filter((b) => !used.has(b.row.id));
  }

  async create(db: Db, tenantId: string, input: CreateClaimInput): Promise<Claim> {
    const e = await this.ctx.visit(db, input.encounterId, 'claim:manage');
    const coverage = (await this.ctx.source.coverages(db, [input.coverageId])).get(input.coverageId);
    if (!coverage || coverage.patientId !== e.patientId)
      throw Errors.validation([
        { field: 'coverageId', code: 'coverage', message: 'This coverage belongs to another patient.' },
      ]);
    if (!coverage.payerId)
      throw Errors.validation([
        { field: 'coverageId', code: 'coverage', message: 'Link this coverage to a payer first.' },
      ]);
    const bills = await this.openBills(db, e.id, input.coverageId, null);
    if (!bills.length)
      throw Errors.invalidTransition(
        'This visit has no issued bill with an open payer share for this coverage.',
      );
    const claimed = bills.reduce((s, b) => s + b.payerBalance, 0);
    const { number } = await this.numbers.issue(db, tenantId, 'claim', e.branchId);
    let row: ClaimRow;
    try {
      [row] = (await db
        .insert(claims)
        .values({
          id: newId(),
          tenantId,
          number,
          hospitalId: e.hospitalId,
          branchId: e.branchId,
          encounterId: e.id,
          patientId: e.patientId,
          coverageId: input.coverageId,
          payerId: coverage.payerId,
          claimedMinor: claimed,
          createdBy: actorId(),
          updatedBy: actorId(),
        })
        .returning()) as [ClaimRow];
    } catch (err) {
      if (isPgError(err, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('This visit already has a claim for this coverage.', { code: 'duplicate' });
      throw err;
    }
    await this.link(db, tenantId, row.id, bills);
    await this.event(db, tenantId, row, 'created', { amountMinor: claimed });
    return this.detail(db, row);
  }

  private async link(
    db: Db,
    tenantId: string,
    claimId: string,
    bills: { row: { id: string }; payerBalance: number }[],
  ) {
    if (!bills.length) return;
    await db.insert(claimBills).values(
      bills.map((b) => ({
        id: newId(),
        tenantId,
        claimId,
        billId: b.row.id,
        amountMinor: b.payerBalance,
        addedBy: actorId(),
      })),
    );
  }

  /** Adds bills issued since the draft was made and recomputes the claimed amount. */
  async refresh(db: Db, tenantId: string, id: string, version: number) {
    const row = await this.load(db, id, 'claim:manage', true);
    if (row.status !== 'draft') throw Errors.invalidTransition('Only a draft claim can be refreshed.');
    const added = await this.openBills(db, row.encounterId, row.coverageId, row.id);
    await this.link(db, tenantId, row.id, added);
    const links = await db.select().from(claimBills).where(eq(claimBills.claimId, row.id));
    const rows = await this.bills.rows(
      db,
      links.map((l) => l.billId),
    );
    const claimed = rows.reduce((s, b) => s + this.bills.payerBalance(b), 0);
    if (claimed <= 0)
      throw Errors.invalidTransition('The bills of this claim have no open payer share. Cancel the claim.');
    const after = await this.save(db, row, version, { claimedMinor: claimed });
    await this.event(db, tenantId, after, 'refreshed', { amountMinor: claimed });
    return this.detail(db, after);
  }

  async submit(db: Db, tenantId: string, id: string, version: number, input: InsuranceStepInput) {
    const row = await this.load(db, id, 'claim:manage', true);
    if (row.status !== 'draft' && row.status !== 'query')
      throw Errors.invalidTransition('Only a draft or a query can be submitted.');
    const answered = row.status === 'query';
    const after = await this.save(db, row, version, {
      status: 'submitted',
      submittedAt: row.submittedAt ?? new Date(),
      payerReference: input.payerReference ?? row.payerReference,
    });
    await this.event(db, tenantId, after, answered ? 'query_answered' : 'submitted', {
      ...input,
      amountMinor: answered ? null : row.claimedMinor,
    });
    return this.detail(db, after);
  }

  async query(db: Db, tenantId: string, id: string, version: number, note: string) {
    const row = await this.load(db, id, 'claim:manage', true);
    if (row.status !== 'submitted') throw Errors.invalidTransition('Only a submitted claim can be queried.');
    const after = await this.save(db, row, version, { status: 'query' });
    await this.event(db, tenantId, after, 'query', { note });
    return this.detail(db, after);
  }

  async cancel(db: Db, tenantId: string, id: string, version: number, reason: string) {
    const row = await this.load(db, id, 'claim:manage', true);
    if (row.status !== 'draft') throw Errors.invalidTransition('Only a draft claim can be cancelled.');
    const after = await this.save(db, row, version, { status: 'cancelled', cancelReason: reason });
    await this.event(db, tenantId, after, 'cancelled', { note: reason });
    return this.detail(db, after);
  }

  async attach(db: Db, tenantId: string, id: string, documentId: string) {
    const row = await this.load(db, id, 'claim:manage');
    if (row.status === 'cancelled') throw Errors.invalidTransition('This claim is cancelled.');
    await this.ctx.linkDocument(db, tenantId, row.patientId, { claimId: row.id }, documentId);
    return this.detail(db, row);
  }

  /**
   * Records a settlement entry (R15-8): money received, TDS and a disallowed amount, spread over the claim's bills
   * oldest first. The claim closes when nothing is left to settle: settled, rejected (nothing paid) or partially
   * settled (something disallowed).
   */
  async settle(db: Db, tenantId: string, id: string, version: number, input: SettleClaimInput) {
    const row = await this.load(db, id, 'claim:settle', true);
    if (!['submitted', 'query', 'partially_settled'].includes(row.status) || this.closed(row))
      throw Errors.invalidTransition('Only a submitted claim with an amount outstanding can be settled.');
    if (row.version !== version) throw Errors.versionMismatch();
    const today = await this.cashDay.dateOf(db, tenantId, row.branchId);
    if (input.settledOn > today)
      throw Errors.validation([
        { field: 'settledOn', code: 'future', message: 'The settlement date is in the future.' },
      ]);
    const links = await db.select().from(claimBills).where(eq(claimBills.claimId, row.id));
    const billRows = await this.bills.rows(
      db,
      links.map((l) => l.billId),
    );
    const live = billRows.map((b) => ({ id: b.id, balance: this.bills.payerBalance(b) }));
    const liveTotal = live.reduce((s, b) => s + b.balance, 0);
    const outstanding = Math.min(
      row.claimedMinor - row.receivedMinor - row.tdsMinor - row.disallowedMinor,
      liveTotal,
    );
    const total = input.receivedMinor + input.tdsMinor + input.disallowedMinor;
    if (total > outstanding)
      throw Errors.validation([
        {
          field: 'receivedMinor',
          code: 'over_outstanding',
          message: `The claim has ${rupees(outstanding)} outstanding.`,
        },
      ]);
    // Spread received, then TDS, then the disallowed amount over the bills, oldest first.
    const pools = { received: input.receivedMinor, tds: input.tdsMinor, disallowed: input.disallowedMinor };
    const moved = input.disallowedAction === 'moved_to_patient';
    for (const b of live) {
      let room = b.balance;
      const take = (k: keyof typeof pools) => {
        const x = Math.min(room, pools[k]);
        pools[k] -= x;
        room -= x;
        return x;
      };
      const received = take('received');
      const tds = take('tds');
      const disallowed = take('disallowed');
      if (received + tds + disallowed === 0) continue;
      await this.bills.settlePayer(db, tenantId, b.id, {
        receivedMinor: received,
        tdsMinor: tds,
        movedMinor: moved ? disallowed : 0,
        writtenOffMinor: moved ? 0 : disallowed,
        reference: input.payerReference ?? null,
        claimNumber: row.number,
        reason: input.reason ?? null,
      });
    }
    await db.insert(claimSettlements).values({
      id: newId(),
      tenantId,
      claimId: row.id,
      receivedMinor: input.receivedMinor,
      tdsMinor: input.tdsMinor,
      disallowedMinor: input.disallowedMinor,
      disallowedAction: input.disallowedAction ?? null,
      reason: input.reason ?? null,
      payerReference: input.payerReference ?? null,
      settledOn: input.settledOn,
      recordedBy: actorId(),
    });
    const received = row.receivedMinor + input.receivedMinor;
    const tds = row.tdsMinor + input.tdsMinor;
    const disallowed = row.disallowedMinor + input.disallowedMinor;
    const closed = total === outstanding;
    const status: ClaimStatus = !closed
      ? 'partially_settled'
      : received + tds === 0
        ? 'rejected'
        : disallowed === 0
          ? 'settled'
          : 'partially_settled';
    const after = await this.save(db, row, version, {
      status,
      receivedMinor: received,
      tdsMinor: tds,
      disallowedMinor: disallowed,
      settledAt: closed ? new Date() : null,
      payerReference: row.payerReference ?? input.payerReference ?? null,
    });
    await this.event(db, tenantId, after, 'settlement', {
      amountMinor: input.receivedMinor,
      payerReference: input.payerReference,
      note: input.reason,
    });
    if (input.disallowedMinor)
      await this.audit.record(db, {
        tenantId,
        action: moved ? 'claim.disallowed_moved' : 'claim.disallowed_written_off',
        resourceType: 'claim',
        resourceId: row.id,
        branchId: row.branchId,
        reason: input.reason!,
        changes: { number: row.number, amountMinor: input.disallowedMinor },
      });
    return this.detail(db, after);
  }
}
