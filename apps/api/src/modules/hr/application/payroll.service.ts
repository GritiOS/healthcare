import { Injectable } from '@nestjs/common';
import type {
  PayComponent,
  PayComponentInput,
  PayrollAdjustmentInput,
  PayrollRunInput,
  Payslip,
  PutPayStructureInput,
  UpdatePayComponentInput,
} from '@hms/contracts';
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import { PaperSize, PdfService } from '../../../platform/pdf';
import {
  EmployeePayRow,
  employeePay,
  EmployeeRow,
  employees,
  PayComponentRow,
  payComponents,
  payrollAdjustments,
  PayrollAdjustmentRow,
  PayrollRunRow,
  payrollRuns,
  payslipLines,
  PayslipLineRow,
  PayslipRow,
  payslips,
} from '../infrastructure/schema';
import { AttendanceService } from './attendance.service';
import { EmployeesService } from './employees.service';
import { actorId, HrSource, iso, monthBounds, uniq } from './hr-source';

/** P15-1: payslips say that nothing statutory is computed (M8). */
export const STATUTORY_NOTE =
  'Statutory deductions (PF, ESI, professional tax, TDS) are not computed by this system; only the pay components set up by the hospital are applied.';

const money = (minor: number) =>
  `₹${(minor / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** Monthly amounts of a pay structure: fixed amounts (prorated when asked) and percentages of fixed components. */
export const structureAmounts = (
  lines: Pick<EmployeePayRow, 'componentId' | 'amountMinor' | 'rateBp'>[],
  components: Map<string, PayComponentRow>,
  factor: number,
) => {
  const fixed = new Map<string, number>();
  for (const l of lines) {
    const c = components.get(l.componentId);
    if (!c || c.calc !== 'fixed' || l.amountMinor === null) continue;
    fixed.set(c.id, c.prorated ? Math.round(l.amountMinor * factor) : l.amountMinor);
  }
  const out = new Map<string, number>(fixed);
  for (const l of lines) {
    const c = components.get(l.componentId);
    if (!c || c.calc !== 'percent' || l.rateBp === null) continue;
    const base = c.percentOf.reduce((a, id) => a + (fixed.get(id) ?? 0), 0);
    out.set(c.id, Math.round((base * l.rateBp) / 10_000));
  }
  return out;
};

/**
 * Payroll (R15-65): pay components the organization defines (no statutory deductions are shipped, P15-1), each
 * employee's pay structure, and a monthly run per branch that works out payslips from the structure and attendance:
 * loss-of-pay days reduce prorated components, percentages follow the components they are taken of, and one-off
 * adjustments (arrears, recoveries) are added. A draft is recalculated at will; an approved run is final (HR-02) and
 * closes that month's attendance and leave. Pay is seen only with `payroll:view`, and by the employee once approved
 * (HR-03).
 */
@Injectable()
export class PayrollService {
  constructor(
    private readonly access: AccessService,
    private readonly attendance: AttendanceService,
    private readonly audit: AuditService,
    private readonly employees: EmployeesService,
    private readonly numbers: DocumentNumberService,
    private readonly pdf: PdfService,
    private readonly source: HrSource,
  ) {}

  // ------------------------------------------------------------------------------------------------ components
  private async componentMap(db: Db) {
    const rows = await db.select().from(payComponents);
    return new Map(rows.map((r) => [r.id, r]));
  }

  private describeComponent(r: PayComponentRow, all: Map<string, PayComponentRow>): PayComponent {
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      kind: r.kind,
      calc: r.calc,
      percentOf: r.percentOf.map((id) => ({ id, code: all.get(id)?.code ?? '' })),
      prorated: r.prorated,
      sortOrder: r.sortOrder,
      isActive: r.isActive,
      version: r.version,
    };
  }

  async components(db: Db) {
    const all = await this.componentMap(db);
    const rows = [...all.values()].sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code));
    return { data: rows.map((r) => this.describeComponent(r, all)) };
  }

  /** A percentage is taken only of fixed components. */
  private async checkPercentOf(db: Db, calc: 'fixed' | 'percent', percentOf: string[]) {
    if (calc === 'fixed') {
      if (percentOf.length)
        throw Errors.validation([
          { field: 'percentOf', code: 'fixed', message: 'A fixed component is not a percentage of others.' },
        ]);
      return;
    }
    if (!percentOf.length)
      throw Errors.validation([
        { field: 'percentOf', code: 'required', message: 'Name the components the percentage is taken of.' },
      ]);
    const all = await this.componentMap(db);
    for (const id of percentOf) {
      const c = all.get(id);
      if (!c || c.calc !== 'fixed')
        throw Errors.validation([
          {
            field: 'percentOf',
            code: 'not_fixed',
            message: 'A percentage is taken only of fixed components.',
          },
        ]);
    }
  }

  async createComponent(db: Db, tenantId: string, input: PayComponentInput) {
    this.access.assertOrganization('hr:configure');
    const percentOf = uniq(input.percentOf ?? []);
    await this.checkPercentOf(db, input.calc, percentOf);
    const actor = actorId();
    try {
      const [row] = await db
        .insert(payComponents)
        .values({
          id: newId(),
          tenantId,
          code: input.code,
          name: input.name,
          kind: input.kind,
          calc: input.calc,
          percentOf,
          prorated: input.prorated ?? true,
          sortOrder: input.sortOrder ?? 0,
          createdBy: actor,
          updatedBy: actor,
        })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'pay_component.created',
        resourceType: 'pay_component',
        resourceId: row!.id,
        changes: { code: input.code, kind: input.kind, calc: input.calc },
      });
      return this.describeComponent(row!, await this.componentMap(db));
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('A pay component with this code already exists.', { code: 'duplicate' });
      throw e;
    }
  }

  async updateComponent(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: UpdatePayComponentInput,
  ) {
    this.access.assertOrganization('hr:configure');
    const [before] = await db.select().from(payComponents).where(eq(payComponents.id, id)).for('update');
    if (!before) throw Errors.notFound('Pay component');
    if (before.version !== version) throw Errors.versionMismatch();
    const calc = input.calc ?? before.calc;
    const percentOf = input.percentOf !== undefined ? uniq(input.percentOf) : before.percentOf;
    if (input.calc !== undefined || input.percentOf !== undefined) {
      if (percentOf.includes(id))
        throw Errors.validation([
          { field: 'percentOf', code: 'self', message: 'A component cannot refer to itself.' },
        ]);
      await this.checkPercentOf(db, calc, percentOf);
      if (input.calc && input.calc !== before.calc) {
        const [used] = await db
          .select({ id: employeePay.id })
          .from(employeePay)
          .where(eq(employeePay.componentId, id));
        if (used)
          throw Errors.conflict('Employees are paid with this component; add a new one instead.', {
            code: 'in_use',
          });
      }
    }
    if (calc === 'percent' && before.calc === 'fixed') {
      const [referred] = await db
        .select({ id: payComponents.id })
        .from(payComponents)
        .where(and(sql`${id}::uuid = ANY(${payComponents.percentOf})`, eq(payComponents.isActive, true)));
      if (referred)
        throw Errors.conflict('Other components are a percentage of this one; it must stay fixed.', {
          code: 'referred',
        });
    }
    try {
      const [after] = await db
        .update(payComponents)
        .set({
          ...input,
          percentOf,
          updatedAt: new Date(),
          updatedBy: actorId(),
          version: before.version + 1,
        })
        .where(eq(payComponents.id, id))
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'pay_component.updated',
        resourceType: 'pay_component',
        resourceId: id,
        changes: { fields: Object.keys(input) },
      });
      return this.describeComponent(after!, await this.componentMap(db));
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('A pay component with this code already exists.', { code: 'duplicate' });
      throw e;
    }
  }

  // ------------------------------------------------------------------------------------------------ pay structure
  private async structureOf(db: Db, e: EmployeeRow) {
    const [lines, all, names] = await Promise.all([
      db
        .select()
        .from(employeePay)
        .where(and(eq(employeePay.employeeId, e.id), eq(employeePay.isActive, true))),
      this.componentMap(db),
      this.employees.names(db, [e]),
    ]);
    const live = lines
      .filter((l) => all.get(l.componentId)?.isActive)
      .sort((a, b) => {
        const x = all.get(a.componentId)!;
        const y = all.get(b.componentId)!;
        return x.sortOrder - y.sortOrder || x.code.localeCompare(y.code);
      });
    const amounts = structureAmounts(live, all, 1);
    let gross = 0;
    let deductions = 0;
    const out = live.map((l) => {
      const c = all.get(l.componentId)!;
      const monthly = amounts.get(c.id) ?? 0;
      if (c.kind === 'earning') gross += monthly;
      else deductions += monthly;
      return {
        component: { id: c.id, code: c.code, name: c.name, kind: c.kind, calc: c.calc },
        amountMinor: l.amountMinor,
        rateBp: l.rateBp,
        monthlyMinor: monthly,
      };
    });
    return {
      employee: { id: e.id, number: e.number, name: names.get(e.id) ?? '' },
      lines: out,
      grossMinor: gross,
      deductionsMinor: deductions,
      netMinor: gross - deductions,
    };
  }

  async structure(db: Db, employeeId: string) {
    const e = await this.employees.load(db, employeeId, 'payroll:view');
    return this.structureOf(db, e);
  }

  /** Replaces the employee's pay structure: listed components are set, others stop. */
  async putStructure(db: Db, tenantId: string, employeeId: string, input: PutPayStructureInput) {
    const e = await this.employees.load(db, employeeId, 'payroll:manage');
    const all = await this.componentMap(db);
    const seen = new Set<string>();
    for (const [i, l] of input.lines.entries()) {
      const c = all.get(l.componentId);
      const err = (code: string, message: string) =>
        Errors.validation([{ field: `lines.${i}.componentId`, code, message }]);
      if (!c || !c.isActive) throw err('not_found', 'Choose an active pay component.');
      if (seen.has(c.id)) throw err('duplicate', 'Each component appears once.');
      seen.add(c.id);
      if ((c.calc === 'fixed') !== (l.amountMinor !== undefined))
        throw err(
          'value',
          c.calc === 'fixed' ? `Give an amount for ${c.code}.` : `Give a rate for ${c.code}.`,
        );
    }
    const existing = await db.select().from(employeePay).where(eq(employeePay.employeeId, e.id));
    const byComponent = new Map(existing.map((r) => [r.componentId, r]));
    const actor = actorId();
    for (const l of input.lines) {
      const before = byComponent.get(l.componentId);
      const value = { amountMinor: l.amountMinor ?? null, rateBp: l.rateBp ?? null, isActive: true };
      if (before)
        await db
          .update(employeePay)
          .set({ ...value, updatedAt: new Date(), updatedBy: actor, version: before.version + 1 })
          .where(eq(employeePay.id, before.id));
      else
        await db.insert(employeePay).values({
          id: newId(),
          tenantId,
          employeeId: e.id,
          componentId: l.componentId,
          ...value,
          createdBy: actor,
          updatedBy: actor,
        });
    }
    for (const r of existing)
      if (r.isActive && !seen.has(r.componentId))
        await db
          .update(employeePay)
          .set({ isActive: false, updatedAt: new Date(), updatedBy: actor, version: r.version + 1 })
          .where(eq(employeePay.id, r.id));
    // Amounts are not written to the audit trail (HR-03); only which components were set.
    await this.audit.record(db, {
      tenantId,
      action: 'pay_structure.changed',
      resourceType: 'employee',
      resourceId: e.id,
      branchId: e.branchId,
      changes: { components: input.lines.map((l) => all.get(l.componentId)!.code) },
    });
    return this.structureOf(db, e);
  }

  // ------------------------------------------------------------------------------------------------ runs
  private async describeRuns(db: Db, rows: PayrollRunRow[]) {
    const [branches, approvers] = await Promise.all([
      this.source.branches(
        db,
        rows.map((r) => r.branchId),
      ),
      this.source.members(
        db,
        rows.map((r) => r.approvedBy),
      ),
    ]);
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      branch: { id: r.branchId, name: branches.get(r.branchId) ?? '' },
      year: r.year,
      month: r.month,
      status: r.status,
      employees: r.employees,
      grossMinor: r.grossMinor,
      deductionsMinor: r.deductionsMinor,
      netMinor: r.netMinor,
      computedAt: iso(r.computedAt),
      approvedAt: iso(r.approvedAt),
      approvedBy: r.approvedBy ? (approvers.get(r.approvedBy)?.name ?? null) : null,
      cancelReason: r.cancelReason,
      version: r.version,
    }));
  }

  async runs(db: Db, q: { branchId: string; year?: number }) {
    await this.employees.assertBranch(db, q.branchId, 'payroll:view');
    const rows = await db
      .select()
      .from(payrollRuns)
      .where(and(eq(payrollRuns.branchId, q.branchId), q.year ? eq(payrollRuns.year, q.year) : undefined))
      .orderBy(desc(payrollRuns.year), desc(payrollRuns.month), desc(payrollRuns.createdAt));
    return { data: await this.describeRuns(db, rows) };
  }

  private async loadRun(db: Db, id: string, permission: string, lock = false) {
    const q = db.select().from(payrollRuns).where(eq(payrollRuns.id, id));
    const [run] = lock ? await q.for('update') : await q;
    if (!run) throw Errors.notFound('Payroll run');
    const chain = await this.access.chain(db, 'branch', run.branchId);
    if (!chain || !this.access.covers(permission, chain)) {
      if (chain && permission !== 'payroll:view' && this.access.covers('payroll:view', chain))
        throw Errors.permissionDenied();
      throw Errors.notFound('Payroll run');
    }
    return run;
  }

  async create(db: Db, tenantId: string, input: PayrollRunInput) {
    await this.employees.assertBranch(db, input.branchId, 'payroll:manage');
    const branch = await this.source.branch(db, input.branchId);
    if (!branch) throw Errors.notFound('Branch');
    const today = await this.source.today(db, await this.source.timeZone(db, tenantId, input.branchId));
    const { first } = monthBounds(input.year, input.month);
    if (first > today)
      throw Errors.validation([
        { field: 'month', code: 'future', message: 'Run payroll once the month has begun.' },
      ]);
    const { number } = await this.numbers.issue(db, tenantId, 'payroll_run', input.branchId);
    const actor = actorId();
    let run: PayrollRunRow;
    try {
      [run] = (await db
        .insert(payrollRuns)
        .values({
          id: newId(),
          tenantId,
          number,
          hospitalId: branch.hospitalId,
          branchId: input.branchId,
          year: input.year,
          month: input.month,
          createdBy: actor,
          updatedBy: actor,
        })
        .returning()) as [PayrollRunRow];
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('This branch already has a payroll run for the month.', { code: 'duplicate' });
      throw e;
    }
    run = await this.compute(db, tenantId, run);
    await this.audit.record(db, {
      tenantId,
      action: 'payroll_run.created',
      resourceType: 'payroll_run',
      resourceId: run.id,
      branchId: run.branchId,
      changes: { number, year: input.year, month: input.month, employees: run.employees },
    });
    return this.detail(db, run.id);
  }

  private async clear(db: Db, runId: string) {
    const slips = await db.select({ id: payslips.id }).from(payslips).where(eq(payslips.runId, runId));
    if (slips.length) {
      await db.delete(payslipLines).where(
        inArray(
          payslipLines.payslipId,
          slips.map((s) => s.id),
        ),
      );
      await db.delete(payslips).where(eq(payslips.runId, runId));
    }
  }

  /** Works out every payslip of a draft run afresh. */
  private async compute(db: Db, tenantId: string, run: PayrollRunRow): Promise<PayrollRunRow> {
    await this.clear(db, run.id);
    const { first, last, days } = monthBounds(run.year, run.month);
    const people = await db
      .select()
      .from(employees)
      .where(
        and(
          eq(employees.branchId, run.branchId),
          lte(employees.joinedOn, last),
          or(isNull(employees.leftOn), gte(employees.leftOn, first)),
        ),
      )
      .orderBy(asc(employees.number));
    const all = await this.componentMap(db);
    const pay = people.length
      ? await db
          .select()
          .from(employeePay)
          .where(
            and(
              inArray(
                employeePay.employeeId,
                people.map((p) => p.id),
              ),
              eq(employeePay.isActive, true),
            ),
          )
      : [];
    const payBy = new Map<string, EmployeePayRow[]>();
    for (const l of pay)
      if (all.get(l.componentId)?.isActive) payBy.set(l.employeeId, [...(payBy.get(l.employeeId) ?? []), l]);
    // One live payslip per employee and month: someone moved from another branch is paid by the run holding them (M5).
    const elsewhere = new Set(
      people.length
        ? (
            await db
              .select({ employeeId: payslips.employeeId })
              .from(payslips)
              .innerJoin(payrollRuns, eq(payrollRuns.id, payslips.runId))
              .where(
                and(
                  inArray(
                    payslips.employeeId,
                    people.map((p) => p.id),
                  ),
                  eq(payrollRuns.year, run.year),
                  eq(payrollRuns.month, run.month),
                  ne(payrollRuns.id, run.id),
                  ne(payrollRuns.status, 'cancelled'),
                ),
              )
          ).map((r) => r.employeeId)
        : [],
    );
    const paid = people.filter((p) => payBy.has(p.id) && !elsewhere.has(p.id));
    const adjustments = await db
      .select()
      .from(payrollAdjustments)
      .where(eq(payrollAdjustments.runId, run.id));
    const [sheets, names, departments] = await Promise.all([
      this.attendance.sheets(db, tenantId, run.branchId, paid, run.year, run.month),
      this.employees.names(db, paid),
      this.source.departments(
        db,
        paid.map((p) => p.departmentId),
      ),
    ]);
    let gross = 0;
    let deductions = 0;
    for (const p of paid) {
      const sheet = sheets.get(p.id)!;
      const lop = Math.min(days, Math.round(sheet.lop * 10) / 10);
      const paidDays = days - lop;
      const lines = payBy.get(p.id)!.sort((a, b) => {
        const x = all.get(a.componentId)!;
        const y = all.get(b.componentId)!;
        return x.sortOrder - y.sortOrder || x.code.localeCompare(y.code);
      });
      const amounts = structureAmounts(lines, all, paidDays / days);
      const slipId = newId();
      const rows: (typeof payslipLines.$inferInsert)[] = [];
      let g = 0;
      let d = 0;
      for (const l of lines) {
        const c = all.get(l.componentId)!;
        const amount = amounts.get(c.id) ?? 0;
        if (c.kind === 'earning') g += amount;
        else d += amount;
        rows.push({
          id: newId(),
          tenantId,
          payslipId: slipId,
          lineNo: rows.length + 1,
          componentId: c.id,
          code: c.code,
          name: c.name,
          kind: c.kind,
          amountMinor: amount,
        });
      }
      for (const a of adjustments.filter((x) => x.employeeId === p.id)) {
        if (a.kind === 'earning') g += a.amountMinor;
        else d += a.amountMinor;
        rows.push({
          id: newId(),
          tenantId,
          payslipId: slipId,
          lineNo: rows.length + 1,
          adjustmentId: a.id,
          name: a.label,
          kind: a.kind,
          amountMinor: a.amountMinor,
        });
      }
      await db.insert(payslips).values({
        id: slipId,
        tenantId,
        runId: run.id,
        employeeId: p.id,
        employeeName: names.get(p.id) ?? '',
        employeeNumber: p.number,
        designation: p.designation,
        departmentName: p.departmentId ? (departments.get(p.departmentId)?.name ?? null) : null,
        bankAccountLast4: p.bankAccountLast4,
        daysInMonth: days,
        paidDays,
        lopDays: lop,
        grossMinor: g,
        deductionsMinor: d,
        netMinor: g - d,
      });
      if (rows.length) await db.insert(payslipLines).values(rows);
      gross += g;
      deductions += d;
    }
    const actor = actorId();
    const [after] = await db
      .update(payrollRuns)
      .set({
        employees: paid.length,
        grossMinor: gross,
        deductionsMinor: deductions,
        netMinor: gross - deductions,
        computedAt: new Date(),
        computedBy: actor,
        updatedAt: new Date(),
        updatedBy: actor,
        version: run.version + 1,
      })
      .where(eq(payrollRuns.id, run.id))
      .returning();
    return after!;
  }

  async recalculate(db: Db, tenantId: string, id: string, version: number) {
    const run = await this.loadRun(db, id, 'payroll:manage', true);
    if (run.version !== version) throw Errors.versionMismatch();
    if (run.status !== 'draft') throw Errors.invalidTransition('Only a draft run can be recalculated.');
    const after = await this.compute(db, tenantId, run);
    await this.audit.record(db, {
      tenantId,
      action: 'payroll_run.recalculated',
      resourceType: 'payroll_run',
      resourceId: id,
      branchId: run.branchId,
      changes: { employees: after.employees },
    });
    return this.detail(db, id);
  }

  async approve(db: Db, tenantId: string, id: string, version: number) {
    const draft = await this.loadRun(db, id, 'payroll:approve', true);
    if (draft.version !== version) throw Errors.versionMismatch();
    if (draft.status !== 'draft') throw Errors.invalidTransition('Only a draft run can be approved.');
    // Q-1 (approved 2026-12-18, M3): a month is paid once it is over in the branch's time zone.
    const today = await this.source.today(db, await this.source.timeZone(db, tenantId, draft.branchId));
    if (monthBounds(draft.year, draft.month).last >= today)
      throw Errors.conflict('Payroll for a month is approved once the month is over.', {
        code: 'month_not_over',
      });
    // M4: the payslips are worked out again from the current attendance, leave and pay before they become final.
    const run = await this.compute(db, tenantId, draft);
    if (!run.employees) throw Errors.invalidTransition('There are no payslips in this run.');
    const [negative] = await db
      .select({ number: payslips.employeeNumber })
      .from(payslips)
      .where(and(eq(payslips.runId, id), sql`${payslips.netMinor} < 0`));
    if (negative)
      throw Errors.conflict(`The net pay of ${negative.number} is below zero; correct it before approving.`, {
        code: 'negative_net',
      });
    const actor = actorId();
    await db
      .update(payrollRuns)
      .set({
        status: 'approved',
        approvedAt: new Date(),
        approvedBy: actor,
        updatedAt: new Date(),
        updatedBy: actor,
        version: run.version + 1,
      })
      .where(eq(payrollRuns.id, id));
    await this.audit.record(db, {
      tenantId,
      action: 'payroll_run.approved',
      resourceType: 'payroll_run',
      resourceId: id,
      branchId: run.branchId,
      changes: { number: run.number, employees: run.employees },
    });
    return this.detail(db, id);
  }

  async cancel(db: Db, tenantId: string, id: string, version: number, reason: string) {
    const run = await this.loadRun(db, id, 'payroll:manage', true);
    if (run.version !== version) throw Errors.versionMismatch();
    if (run.status !== 'draft') throw Errors.invalidTransition('Only a draft run can be cancelled.');
    await db
      .update(payrollRuns)
      .set({
        status: 'cancelled',
        cancelReason: reason,
        updatedAt: new Date(),
        updatedBy: actorId(),
        version: run.version + 1,
      })
      .where(eq(payrollRuns.id, id));
    await this.audit.record(db, {
      tenantId,
      action: 'payroll_run.cancelled',
      resourceType: 'payroll_run',
      resourceId: id,
      branchId: run.branchId,
      reason,
    });
    return this.detail(db, id);
  }

  async addAdjustment(
    db: Db,
    tenantId: string,
    runId: string,
    version: number,
    input: PayrollAdjustmentInput,
  ) {
    const run = await this.loadRun(db, runId, 'payroll:manage', true);
    if (run.version !== version) throw Errors.versionMismatch();
    if (run.status !== 'draft') throw Errors.invalidTransition('Adjustments are made on a draft run.');
    const [slip] = await db
      .select({ id: payslips.id })
      .from(payslips)
      .where(and(eq(payslips.runId, runId), eq(payslips.employeeId, input.employeeId)));
    if (!slip)
      throw Errors.validation([
        { field: 'employeeId', code: 'not_in_run', message: 'This employee has no payslip in the run.' },
      ]);
    const [row] = await db
      .insert(payrollAdjustments)
      .values({
        id: newId(),
        tenantId,
        runId,
        employeeId: input.employeeId,
        kind: input.kind,
        label: input.label,
        amountMinor: input.amountMinor,
        reason: input.reason,
        createdBy: actorId()!,
      })
      .returning();
    await this.compute(db, tenantId, run);
    await this.audit.record(db, {
      tenantId,
      action: 'payroll_adjustment.added',
      resourceType: 'payroll_run',
      resourceId: runId,
      branchId: run.branchId,
      changes: { adjustmentId: row!.id, employeeId: input.employeeId, kind: input.kind, label: input.label },
      reason: input.reason,
    });
    return this.detail(db, runId);
  }

  async removeAdjustment(db: Db, tenantId: string, id: string, version: number) {
    const [adj] = await db.select().from(payrollAdjustments).where(eq(payrollAdjustments.id, id));
    if (!adj) throw Errors.notFound('Adjustment');
    const run = await this.loadRun(db, adj.runId, 'payroll:manage', true);
    if (run.version !== version) throw Errors.versionMismatch();
    if (run.status !== 'draft') throw Errors.invalidTransition('Adjustments are changed on a draft run.');
    await this.clear(db, run.id);
    await db.delete(payrollAdjustments).where(eq(payrollAdjustments.id, id));
    await this.compute(db, tenantId, run);
    await this.audit.record(db, {
      tenantId,
      action: 'payroll_adjustment.removed',
      resourceType: 'payroll_run',
      resourceId: run.id,
      branchId: run.branchId,
      changes: { adjustmentId: id, employeeId: adj.employeeId, label: adj.label },
    });
    return this.detail(db, run.id);
  }

  // ------------------------------------------------------------------------------------------------ reading
  private async describeSlips(db: Db, slips: PayslipRow[], runs: PayrollRunRow[], withLines = true) {
    const runBy = new Map(runs.map((r) => [r.id, r]));
    const lines: PayslipLineRow[] =
      withLines && slips.length
        ? await db
            .select()
            .from(payslipLines)
            .where(
              inArray(
                payslipLines.payslipId,
                slips.map((s) => s.id),
              ),
            )
            .orderBy(asc(payslipLines.lineNo))
        : [];
    return slips.map((s) => {
      const run = runBy.get(s.runId)!;
      return {
        id: s.id,
        runId: run.id,
        runNumber: run.number,
        year: run.year,
        month: run.month,
        status: run.status,
        employee: { id: s.employeeId, number: s.employeeNumber, name: s.employeeName },
        designation: s.designation,
        department: s.departmentName,
        bankAccountLast4: s.bankAccountLast4,
        daysInMonth: s.daysInMonth,
        paidDays: s.paidDays,
        lopDays: s.lopDays,
        grossMinor: s.grossMinor,
        deductionsMinor: s.deductionsMinor,
        netMinor: s.netMinor,
        lines: lines
          .filter((l) => l.payslipId === s.id)
          .map((l) => ({
            code: l.code,
            name: l.name,
            kind: l.kind,
            amountMinor: l.amountMinor,
            adjustment: !!l.adjustmentId,
          })),
      };
    });
  }

  private async describeAdjustments(db: Db, rows: PayrollAdjustmentRow[]) {
    if (!rows.length) return [];
    const people = await db
      .select()
      .from(employees)
      .where(inArray(employees.id, uniq(rows.map((r) => r.employeeId))));
    const names = await this.employees.names(db, people);
    const by = new Map(people.map((p) => [p.id, p]));
    return rows.map((r) => ({
      id: r.id,
      employee: {
        id: r.employeeId,
        number: by.get(r.employeeId)?.number ?? '',
        name: names.get(r.employeeId) ?? '',
      },
      kind: r.kind,
      label: r.label,
      amountMinor: r.amountMinor,
      reason: r.reason,
    }));
  }

  async detail(db: Db, id: string) {
    const run = await this.loadRun(db, id, 'payroll:view');
    const [slips, adjustments] = await Promise.all([
      db.select().from(payslips).where(eq(payslips.runId, id)).orderBy(asc(payslips.employeeNumber)),
      db
        .select()
        .from(payrollAdjustments)
        .where(eq(payrollAdjustments.runId, id))
        .orderBy(asc(payrollAdjustments.createdAt)),
    ]);
    return {
      run: (await this.describeRuns(db, [run]))[0]!,
      payslips: await this.describeSlips(db, slips, [run]),
      adjustments: await this.describeAdjustments(db, adjustments),
      withoutPayslip: await this.withoutPayslip(db, run, slips),
    };
  }

  /** Employees working at the run's branch in its month who have no payslip in it (m9). */
  private async withoutPayslip(db: Db, run: PayrollRunRow, slips: PayslipRow[]) {
    if (run.status === 'cancelled') return [];
    const { first, last } = monthBounds(run.year, run.month);
    const active = await db
      .select()
      .from(employees)
      .where(
        and(
          eq(employees.branchId, run.branchId),
          lte(employees.joinedOn, last),
          or(isNull(employees.leftOn), gte(employees.leftOn, first)),
        ),
      )
      .orderBy(asc(employees.number));
    const slipped = new Set(slips.map((s) => s.employeeId));
    const missing = active.filter((e) => !slipped.has(e.id));
    const names = await this.employees.names(db, missing);
    return missing.map((e) => ({ id: e.id, number: e.number, name: names.get(e.id) ?? '' }));
  }

  private async slipWithRun(db: Db, id: string) {
    const [slip] = await db.select().from(payslips).where(eq(payslips.id, id));
    if (!slip) throw Errors.notFound('Payslip');
    const [run] = await db.select().from(payrollRuns).where(eq(payrollRuns.id, slip.runId));
    return { slip, run: run! };
  }

  async payslip(db: Db, id: string): Promise<Payslip> {
    const { slip } = await this.slipWithRun(db, id);
    const run = await this.loadRun(db, slip.runId, 'payroll:view').catch(() => {
      throw Errors.notFound('Payslip');
    });
    return (await this.describeSlips(db, [slip], [run]))[0]!;
  }

  /** The signed-in employee's payslip; only approved runs are shown (HR-03). */
  async myPayslip(db: Db, id: string): Promise<Payslip> {
    const me = await this.employees.requireMine(db);
    const { slip, run } = await this.slipWithRun(db, id);
    if (slip.employeeId !== me.id || run.status !== 'approved') throw Errors.notFound('Payslip');
    return (await this.describeSlips(db, [slip], [run]))[0]!;
  }

  async myPayslips(db: Db) {
    const me = await this.employees.requireMine(db);
    const slips = await db.select().from(payslips).where(eq(payslips.employeeId, me.id));
    if (!slips.length) return { data: [] };
    const runs = await db
      .select()
      .from(payrollRuns)
      .where(
        and(
          inArray(
            payrollRuns.id,
            slips.map((s) => s.runId),
          ),
          eq(payrollRuns.status, 'approved'),
        ),
      );
    const approved = new Set(runs.map((r) => r.id));
    const list = await this.describeSlips(
      db,
      slips.filter((s) => approved.has(s.runId)),
      runs,
      false,
    );
    list.sort((a, b) => b.year - a.year || b.month - a.month);
    return { data: list.map(({ lines: _lines, ...rest }) => rest) };
  }

  // ------------------------------------------------------------------------------------------------ PDF
  async pdfFor(
    db: Db,
    tenantId: string,
    id: string,
    own: boolean,
  ): Promise<{ bytes: Buffer; fileName: string }> {
    const slip = own ? await this.myPayslip(db, id) : await this.payslip(db, id);
    const { run } = await this.slipWithRun(db, id);
    const head = await this.source.letterhead(db, run.branchId);
    const size = await this.source.setting<PaperSize>(db, tenantId, 'print.paperSize', run.branchId);
    await this.audit.record(db, {
      tenantId,
      action: 'payslip.printed',
      resourceType: 'payslip',
      resourceId: id,
      branchId: run.branchId,
    });
    const period = `${MONTHS[slip.month - 1]} ${slip.year}`;
    const bytes = await this.pdf.render(size, { title: `Payslip ${slip.employee.number} ${period}` }, (w) => {
      w.title(head.organization);
      w.text(head.hospital === head.branch ? head.hospital : `${head.hospital} — ${head.branch}`, {
        bold: true,
      });
      if (head.address) w.text(head.address, { muted: true });
      w.rule();
      w.text(`Payslip for ${period}`, { bold: true, size: 12 });
      w.space(0.3);
      if (slip.status === 'draft') w.banner('Draft — not approved', 'warning');
      w.pairs([
        ['Employee', `${slip.employee.name} (${slip.employee.number})`],
        ['Designation', slip.designation],
        ['Department', slip.department],
        ['Bank account', slip.bankAccountLast4 ? `•••• ${slip.bankAccountLast4}` : null],
      ]);
      w.pairs([
        ['Days in month', String(slip.daysInMonth)],
        ['Paid days', String(slip.paidDays)],
        ['Loss of pay days', String(slip.lopDays)],
      ]);
      w.space(0.5);
      const table = (kind: 'earning' | 'deduction', header: string) => {
        const lines = slip.lines.filter((l) => l.kind === kind);
        if (!lines.length) return;
        w.table(
          [
            { header, width: 70 },
            { header: 'Amount', width: 30, align: 'right' },
          ],
          lines.map((l) => [l.adjustment ? `${l.name} (adjustment)` : l.name, money(l.amountMinor)]),
        );
      };
      table('earning', 'Earnings');
      w.text(`Gross ${money(slip.grossMinor)}`, { align: 'right', bold: true });
      w.space(0.3);
      table('deduction', 'Deductions');
      w.text(`Deductions ${money(slip.deductionsMinor)}`, { align: 'right', bold: true });
      w.rule();
      w.text(`Net pay ${money(slip.netMinor)}`, { align: 'right', bold: true, size: 12 });
      w.space(1);
      w.text(STATUTORY_NOTE, { muted: true });
      w.text(`Run ${slip.runNumber}. This payslip is computer generated.`, { muted: true });
    });
    return {
      bytes,
      fileName: `payslip-${slip.employee.number}-${slip.year}-${String(slip.month).padStart(2, '0')}.pdf`,
    };
  }
}
