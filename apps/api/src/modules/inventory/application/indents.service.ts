import { Injectable } from '@nestjs/common';
import type { Indent, IndentInput, IndentStatus, IssueIndentInput } from '@hms/contracts';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import type { ScopeChain } from '../../../platform/scopes';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import {
  BatchRow,
  IndentLineRow,
  indentIssueLines,
  indentIssues,
  indentLines,
  IndentRow,
  indents,
} from '../infrastructure/schema';
import { actorId, iso, InventorySource } from './inventory-source';
import { Allocation, StockService } from './stock.service';
import { StoresService } from './stores.service';

const OPEN: IndentStatus[] = ['submitted', 'partly_issued'];

/**
 * Indents (R15-42): a department or ward asks a store for stock; the store issues it in full or in part
 * (first-expiry-first-out or a chosen batch), closes the rest with a reason or rejects the indent. Issues are stock
 * movements `indent_issue` (ST-01) valued at the batch's purchase rate for consumption by department.
 */
@Injectable()
export class IndentsService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly numbers: DocumentNumberService,
    private readonly source: InventorySource,
    private readonly stock: StockService,
    private readonly stores: StoresService,
  ) {}

  /** The scope of the department or ward an indent is for: the ward's department, else its branch. */
  private async requesterChain(
    db: Db,
    r: { departmentId: string | null; wardId: string | null },
  ): Promise<ScopeChain | null> {
    if (r.departmentId) return this.access.chain(db, 'department', r.departmentId);
    const ward = (await this.source.wards(db, [r.wardId])).get(r.wardId ?? '');
    if (!ward) return null;
    return ward.departmentId
      ? this.access.chain(db, 'department', ward.departmentId)
      : this.access.chain(db, 'branch', ward.branchId);
  }

  private async canSee(db: Db, row: IndentRow): Promise<boolean> {
    if (await this.stores.canBranch(db, row.branchId, 'stock:view')) return true;
    const chain = await this.requesterChain(db, row);
    return !!chain && this.access.covers('indent:create', chain);
  }

  private async load(db: Db, id: string, lock = false): Promise<IndentRow> {
    const q = db.select().from(indents).where(eq(indents.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row || !(await this.canSee(db, row))) throw Errors.notFound('Indent');
    return row;
  }

  async describe(db: Db, rows: IndentRow[]): Promise<Indent[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const [lines, issues] = await Promise.all([
      db
        .select()
        .from(indentLines)
        .where(inArray(indentLines.indentId, ids))
        .orderBy(asc(indentLines.lineNo)),
      db
        .select()
        .from(indentIssues)
        .where(inArray(indentIssues.indentId, ids))
        .orderBy(asc(indentIssues.issuedAt)),
    ]);
    const issueLines = issues.length
      ? await db
          .execute<{
            indent_issue_id: string;
            indent_line_id: string;
            batch_id: string;
            batch_no: string;
            expiry_date: string | null;
            quantity: number;
            value_minor: string;
          }>(
            sql`SELECT l.indent_issue_id, l.indent_line_id, l.batch_id, b.batch_no, b.expiry_date::text AS expiry_date,
                       l.quantity, l.value_minor
                  FROM app.indent_issue_lines l JOIN app.stock_batches b ON b.id = l.batch_id
                 WHERE l.indent_issue_id = ANY(${`{${issues.map((i) => i.id).join(',')}}`}::uuid[])`,
          )
          .then((r) => r.rows)
      : [];
    const [arts, storeNames, depts, wards, names] = await Promise.all([
      this.source.articles(db, lines),
      this.stores.names(
        db,
        rows.map((r) => r.storeId),
      ),
      this.source.departments(
        db,
        rows.map((r) => r.departmentId),
      ),
      this.source.wards(
        db,
        rows.map((r) => r.wardId),
      ),
      this.source.members(db, [
        ...rows.flatMap((r) => [r.requestedBy, r.closedBy]),
        ...issues.map((i) => i.issuedBy),
      ]),
    ]);
    const who = (id: string | null) => (id ? { id, name: names.get(id) ?? '' } : null);
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      branchId: r.branchId,
      store: { id: r.storeId, name: storeNames.get(r.storeId) ?? '' },
      department: r.departmentId ? { id: r.departmentId, name: depts.get(r.departmentId)?.name ?? '' } : null,
      ward: r.wardId ? { id: r.wardId, name: wards.get(r.wardId)?.name ?? '' } : null,
      note: r.note,
      status: r.status,
      lines: lines
        .filter((l) => l.indentId === r.id)
        .map((l) => ({
          id: l.id,
          lineNo: l.lineNo,
          ...arts.of(l),
          quantity: l.quantity,
          issuedQuantity: l.issuedQuantity,
        })),
      issues: issues
        .filter((i) => i.indentId === r.id)
        .map((i) => ({
          id: i.id,
          issuedAt: i.issuedAt.toISOString(),
          issuedBy: who(i.issuedBy),
          lines: issueLines
            .filter((x) => x.indent_issue_id === i.id)
            .map((x) => ({
              indentLineId: x.indent_line_id,
              batchId: x.batch_id,
              batchNo: x.batch_no,
              expiryDate: x.expiry_date,
              quantity: x.quantity,
              valueMinor: Number(x.value_minor),
            })),
        })),
      requestedAt: r.requestedAt.toISOString(),
      requestedBy: who(r.requestedBy),
      closedAt: iso(r.closedAt),
      closedBy: who(r.closedBy),
      closeReason: r.closeReason,
      version: r.version,
    }));
  }

  async get(db: Db, id: string): Promise<Indent> {
    return (await this.describe(db, [await this.load(db, id)]))[0]!;
  }

  async list(
    db: Db,
    q: { storeId?: string; departmentId?: string; wardId?: string; status?: IndentStatus; open?: boolean },
  ): Promise<{ data: Indent[] }> {
    if (q.storeId) await this.stores.load(db, q.storeId, 'stock:view');
    const rows = await db
      .select()
      .from(indents)
      .where(
        and(
          q.storeId ? eq(indents.storeId, q.storeId) : undefined,
          q.departmentId ? eq(indents.departmentId, q.departmentId) : undefined,
          q.wardId ? eq(indents.wardId, q.wardId) : undefined,
          q.status ? eq(indents.status, q.status) : undefined,
          q.open ? inArray(indents.status, OPEN) : undefined,
        ),
      )
      .orderBy(desc(indents.requestedAt))
      .limit(500);
    const visible: IndentRow[] = [];
    for (const r of rows) if (await this.canSee(db, r)) visible.push(r);
    return { data: await this.describe(db, visible) };
  }

  async create(db: Db, tenantId: string, input: IndentInput): Promise<Indent> {
    // The requesting side may not see the store's stock; it only names the store.
    const store = await this.stores.find(db, input.storeId);
    if (!store?.isActive)
      throw Errors.validation([{ field: 'storeId', code: 'not_found', message: 'Choose an active store.' }]);
    let branchId: string | null = null;
    if (input.departmentId) {
      const d = (await this.source.departments(db, [input.departmentId])).get(input.departmentId);
      if (!d)
        throw Errors.validation([
          { field: 'departmentId', code: 'not_found', message: 'Department not found.' },
        ]);
      branchId = d.branchId;
    }
    if (input.wardId) {
      const w = (await this.source.wards(db, [input.wardId])).get(input.wardId);
      if (!w) throw Errors.validation([{ field: 'wardId', code: 'not_found', message: 'Ward not found.' }]);
      if (branchId && w.branchId !== branchId)
        throw Errors.validation([
          {
            field: 'wardId',
            code: 'mismatch',
            message: 'The ward is at another branch than the department.',
          },
        ]);
      branchId = w.branchId;
    }
    const chain = await this.requesterChain(db, {
      departmentId: input.departmentId ?? null,
      wardId: input.wardId ?? null,
    });
    if (!chain) throw Errors.notFound('Department');
    this.access.assert('indent:create', chain, 'Department');
    if (branchId !== store.branchId)
      throw Errors.validation([
        { field: 'storeId', code: 'other_branch', message: 'Indent from a store of the same branch.' },
      ]);
    const keys = input.lines.map((l) => l.medicineId ?? l.itemId);
    if (new Set(keys).size !== keys.length)
      throw Errors.validation([
        { field: 'lines', code: 'duplicate', message: 'An article is listed twice.' },
      ]);
    const arts = await this.source.articles(db, input.lines);
    input.lines.forEach((l, i) => {
      const active = l.medicineId
        ? arts.medicines.get(l.medicineId)?.isActive
        : arts.items.get(l.itemId!)?.isActive;
      if (!active)
        throw Errors.validation([
          {
            field: `lines.${i}.${l.medicineId ? 'medicineId' : 'itemId'}`,
            code: 'not_found',
            message: 'Choose an active medicine or item.',
          },
        ]);
    });
    const { number } = await this.numbers.issue(db, tenantId, 'indent', store.branchId);
    const actor = actorId();
    const [row] = await db
      .insert(indents)
      .values({
        id: newId(),
        tenantId,
        number,
        hospitalId: store.hospitalId,
        branchId: store.branchId,
        storeId: store.id,
        departmentId: input.departmentId ?? null,
        wardId: input.wardId ?? null,
        note: input.note ?? null,
        requestedBy: actor!,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await db.insert(indentLines).values(
      input.lines.map((l, i) => ({
        id: newId(),
        tenantId,
        indentId: row!.id,
        lineNo: i + 1,
        medicineId: l.medicineId ?? null,
        itemId: l.itemId ?? null,
        quantity: l.quantity,
      })),
    );
    await this.audit.record(db, {
      tenantId,
      action: 'indent.created',
      resourceType: 'indent',
      resourceId: row!.id,
      branchId: store.branchId,
      changes: { number, storeId: store.id, lines: input.lines.length },
    });
    return this.get(db, row!.id);
  }

  /** Issues stock against an indent (R15-42, ST-01). */
  async issue(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: IssueIndentInput,
  ): Promise<Indent> {
    const row = await this.load(db, id, true);
    const store = await this.stores.load(db, row.storeId, 'indent:issue', true);
    if (row.version !== version) throw Errors.versionMismatch();
    if (!OPEN.includes(row.status)) throw Errors.invalidTransition('This indent is no longer open.');
    const lines = await db.select().from(indentLines).where(eq(indentLines.indentId, id)).for('update');
    const byId = new Map(lines.map((l) => [l.id, l]));
    const day = await this.stock.day(db, tenantId, store.branchId);
    const taken = new Map<string, number>();
    const plan: { line: IndentLineRow; allocations: Allocation[] }[] = [];
    const asked = new Map<string, number>();
    for (const [i, l] of input.lines.entries()) {
      const line = byId.get(l.indentLineId);
      if (!line)
        throw Errors.validation([
          { field: `lines.${i}.indentLineId`, code: 'not_found', message: 'No such line on this indent.' },
        ]);
      const total = (asked.get(line.id) ?? 0) + l.quantity;
      asked.set(line.id, total);
      if (total > line.quantity - line.issuedQuantity)
        throw Errors.validation([
          {
            field: `lines.${i}.quantity`,
            code: 'over_indent',
            message: `Only ${line.quantity - line.issuedQuantity} units are still to be issued on line ${line.lineNo}.`,
          },
        ]);
      let allocations: Allocation[];
      if (l.batchId) {
        const b = (await this.stock.lock(db, [l.batchId])).get(l.batchId);
        if (
          !b ||
          b.storeId !== store.id ||
          (b.medicineId ?? null) !== line.medicineId ||
          (b.itemId ?? null) !== line.itemId
        )
          throw Errors.validation([
            {
              field: `lines.${i}.batchId`,
              code: 'not_found',
              message: 'No such batch of this article in the store.',
            },
          ]);
        const free = b.quantity - (taken.get(b.id) ?? 0);
        if (b.blocked || this.stock.expired(b, day) || free < l.quantity)
          throw Errors.validation([
            {
              field: `lines.${i}.batchId`,
              code: 'not_usable',
              message: `Batch ${b.batchNo} cannot supply ${l.quantity} units (expired, blocked or short).`,
            },
          ]);
        taken.set(b.id, (taken.get(b.id) ?? 0) + l.quantity);
        allocations = [{ batch: b, quantity: l.quantity }];
      } else {
        const got = await this.stock.allocate(db, store.id, line, l.quantity, day, taken);
        if (!Array.isArray(got))
          throw Errors.validation([
            {
              field: `lines.${i}.quantity`,
              code: 'insufficient_stock',
              message: `The store has ${got.available} usable units for line ${line.lineNo}.`,
            },
          ]);
        allocations = got;
      }
      plan.push({ line, allocations });
    }
    const locked = await this.stock.lock(
      db,
      plan.flatMap((p) => p.allocations.map((a) => a.batch.id)),
    );
    const batch = (b: BatchRow) => locked.get(b.id)!;
    const actor = actorId()!;
    const [issue] = await db
      .insert(indentIssues)
      .values({ id: newId(), tenantId, indentId: id, issuedBy: actor })
      .returning();
    await db.insert(indentIssueLines).values(
      plan.flatMap((p) =>
        p.allocations.map((a) => ({
          id: newId(),
          tenantId,
          indentIssueId: issue!.id,
          indentLineId: p.line.id,
          batchId: a.batch.id,
          quantity: a.quantity,
          valueMinor: a.quantity * a.batch.purchaseRateMinor,
        })),
      ),
    );
    await this.stock.post(
      db,
      tenantId,
      store.id,
      plan.flatMap((p) =>
        p.allocations.map((a) => ({
          batch: batch(a.batch),
          kind: 'indent_issue' as const,
          quantity: -a.quantity,
          refType: 'indent_issue' as const,
          refId: issue!.id,
          refNumber: row.number,
        })),
      ),
    );
    for (const [lineId, q] of asked)
      await db
        .update(indentLines)
        .set({ issuedQuantity: sql`${indentLines.issuedQuantity} + ${q}` })
        .where(eq(indentLines.id, lineId));
    const after = await db.select().from(indentLines).where(eq(indentLines.indentId, id));
    const done = after.every((l) => l.issuedQuantity >= l.quantity);
    await this.save(db, row, { status: done ? 'issued' : 'partly_issued' });
    await this.audit.record(db, {
      tenantId,
      action: 'indent.issued',
      resourceType: 'indent',
      resourceId: id,
      branchId: row.branchId,
      changes: { number: row.number, lines: [...asked].map(([line, quantity]) => ({ line, quantity })) },
    });
    return this.get(db, id);
  }

  /** Closes the rest of a partly issued indent, or rejects an indent nothing was issued on, with a reason. */
  async close(db: Db, tenantId: string, id: string, version: number, reason: string): Promise<Indent> {
    const row = await this.load(db, id, true);
    await this.stores.load(db, row.storeId, 'indent:issue');
    if (row.version !== version) throw Errors.versionMismatch();
    if (!OPEN.includes(row.status)) throw Errors.invalidTransition('This indent is no longer open.');
    const status: IndentStatus = row.status === 'submitted' ? 'rejected' : 'closed';
    await this.save(db, row, { status, closedAt: new Date(), closedBy: actorId(), closeReason: reason });
    await this.audit.record(db, {
      tenantId,
      action: `indent.${status}`,
      resourceType: 'indent',
      resourceId: id,
      branchId: row.branchId,
      reason,
    });
    return this.get(db, id);
  }

  /** The requesting side withdraws an indent before anything is issued. */
  async cancel(db: Db, tenantId: string, id: string, version: number, reason: string): Promise<Indent> {
    const row = await this.load(db, id, true);
    const chain = await this.requesterChain(db, row);
    if (!chain) throw Errors.notFound('Indent');
    this.access.assert('indent:create', chain, 'Indent');
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.status !== 'submitted')
      throw Errors.invalidTransition('Only an indent nothing was issued on can be cancelled.');
    await this.save(db, row, {
      status: 'cancelled',
      closedAt: new Date(),
      closedBy: actorId(),
      closeReason: reason,
    });
    await this.audit.record(db, {
      tenantId,
      action: 'indent.cancelled',
      resourceType: 'indent',
      resourceId: id,
      branchId: row.branchId,
      reason,
    });
    return this.get(db, id);
  }

  private async save(db: Db, row: IndentRow, set: Partial<typeof indents.$inferInsert>) {
    const [after] = await db
      .update(indents)
      .set({ ...set, version: row.version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(indents.id, row.id), eq(indents.version, row.version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    return after;
  }
}
