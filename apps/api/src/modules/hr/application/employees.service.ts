import { Inject, Injectable } from '@nestjs/common';
import type {
  CreateEmployeeInput,
  CredentialInput,
  Employee,
  UpdateCredentialInput,
  UpdateEmployeeInput,
} from '@hms/contracts';
import { and, asc, eq, inArray, isNotNull, isNull, lte, or, SQL, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { ENV, Env } from '../../../platform/config';
import { RequestContextStore } from '../../../platform/context';
import { FieldCipher } from '../../../platform/crypto';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import type { ScopeChain } from '../../../platform/scopes';
import { CredentialRow, employeeCredentials, EmployeeRow, employees } from '../infrastructure/schema';
import { actorId, addDays, HrSource, myMembershipId, uniq } from './hr-source';

export type ChainCache = Map<string, ScopeChain | null>;

/**
 * Employees (R15-60) on the one person record (HR-01): a staff member with a login is linked through the membership,
 * whose user holds the name, email and phone; staff without a login hold their own. Credentials with expiry
 * (R15-61). Bank account numbers are encrypted and only the last four digits are ever returned (HR-03). An employee
 * is checked at their department when they have one, otherwise their branch.
 */
@Injectable()
export class EmployeesService {
  private readonly cipher: FieldCipher;

  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly numbers: DocumentNumberService,
    private readonly source: HrSource,
    @Inject(ENV) env: Env,
  ) {
    this.cipher = new FieldCipher(Buffer.from(env.DATA_ENCRYPTION_KEY, 'base64'));
  }

  // ------------------------------------------------------------------------------------------------ access
  async chain(
    db: Db,
    e: Pick<EmployeeRow, 'branchId' | 'departmentId'>,
    cache?: ChainCache,
  ): Promise<ScopeChain | null> {
    const key = e.departmentId ? `d:${e.departmentId}` : `b:${e.branchId}`;
    if (cache?.has(key)) return cache.get(key)!;
    const chain = e.departmentId
      ? await this.access.chain(db, 'department', e.departmentId)
      : await this.access.chain(db, 'branch', e.branchId);
    cache?.set(key, chain);
    return chain;
  }

  async can(db: Db, e: EmployeeRow, permission: string, cache?: ChainCache): Promise<boolean> {
    const chain = await this.chain(db, e, cache);
    if (!chain) return false;
    // Q-4: staff without a department are seen by holders at their branch or above, not from its departments.
    return e.departmentId
      ? this.access.covers(permission, chain)
      : this.access.coversWithin(permission, chain);
  }

  async assertBranch(db: Db, branchId: string, permission: string) {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain) throw Errors.notFound('Branch');
    this.access.assert(permission, chain, 'Branch');
  }

  /**
   * The permission at the branch, or at one of its departments: heads of department and nursing supervisors plan
   * and keep their own department's staff (M9). Lists are then limited to the employees the caller covers.
   */
  async assertBranchOrDepartment(db: Db, branchId: string, permission: string) {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain) throw Errors.notFound('Branch');
    if (this.access.covers(permission, chain)) return;
    const inBranch = RequestContextStore.requireAccess()
      .refs(permission)
      .some((r) => r.type === 'department' && r.chain.branchId === branchId);
    if (!inBranch) this.access.assert(permission, chain, 'Branch');
  }

  /** The employee when the caller holds the permission at their scope; else 404 (no existence leak). */
  async load(db: Db, id: string, permission: string, lock = false): Promise<EmployeeRow> {
    const q = db.select().from(employees).where(eq(employees.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row || !(await this.can(db, row, permission))) throw Errors.notFound('Employee');
    return row;
  }

  async find(db: Db, id: string): Promise<EmployeeRow | null> {
    const [row] = await db.select().from(employees).where(eq(employees.id, id));
    return row ?? null;
  }

  /** The signed-in staff member's employee record, if HR has one. */
  async mine(db: Db): Promise<EmployeeRow | null> {
    const membershipId = myMembershipId();
    if (!membershipId) return null;
    const [row] = await db.select().from(employees).where(eq(employees.membershipId, membershipId));
    return row ?? null;
  }

  async requireMine(db: Db): Promise<EmployeeRow> {
    const row = await this.mine(db);
    if (!row) throw Errors.notFound('Your employee record');
    return row;
  }

  /** Employees of a branch (optionally a department) the caller holds the permission for. */
  async inScope(
    db: Db,
    q: { branchId: string; departmentId?: string; activeOn?: { from: string; to: string } },
    permission: string,
  ): Promise<EmployeeRow[]> {
    const rows = await db
      .select()
      .from(employees)
      .where(
        and(
          eq(employees.branchId, q.branchId),
          q.departmentId ? eq(employees.departmentId, q.departmentId) : undefined,
          q.activeOn ? lte(employees.joinedOn, q.activeOn.to) : undefined,
          q.activeOn
            ? or(isNull(employees.leftOn), sql`${employees.leftOn} >= ${q.activeOn.from}::date`)
            : undefined,
        ),
      )
      .orderBy(asc(employees.number));
    const cache: ChainCache = new Map();
    const out: EmployeeRow[] = [];
    for (const r of rows) if (await this.can(db, r, permission, cache)) out.push(r);
    return out;
  }

  // ------------------------------------------------------------------------------------------------ describe
  /** Display names of employees: their login's name, or their own. */
  async names(db: Db, rows: EmployeeRow[]): Promise<Map<string, string>> {
    const members = await this.source.members(
      db,
      rows.map((r) => r.membershipId),
    );
    return new Map(
      rows.map((r) => [
        r.id,
        r.membershipId ? (members.get(r.membershipId)?.name ?? '') : (r.fullName ?? ''),
      ]),
    );
  }

  async describe(db: Db, rows: EmployeeRow[]): Promise<Employee[]> {
    if (!rows.length) return [];
    const managerIds = uniq(rows.map((r) => r.reportsTo));
    const managers = managerIds.length
      ? await db.select().from(employees).where(inArray(employees.id, managerIds))
      : [];
    const [members, branches, departments, managerNames] = await Promise.all([
      this.source.members(
        db,
        rows.map((r) => r.membershipId),
      ),
      this.source.branches(
        db,
        rows.map((r) => r.branchId),
      ),
      this.source.departments(
        db,
        rows.map((r) => r.departmentId),
      ),
      this.names(db, managers),
    ]);
    const managerBy = new Map(managers.map((m) => [m.id, m]));
    return rows.map((r) => {
      const m = r.membershipId ? members.get(r.membershipId) : undefined;
      const manager = r.reportsTo ? managerBy.get(r.reportsTo) : undefined;
      const dept = r.departmentId ? departments.get(r.departmentId) : undefined;
      return {
        id: r.id,
        number: r.number,
        membershipId: r.membershipId,
        name: m?.name ?? r.fullName ?? '',
        email: m?.email ?? r.email,
        phone: m?.phone ?? r.phone,
        branch: { id: r.branchId, name: branches.get(r.branchId) ?? '' },
        department: dept ? { id: dept.id, name: dept.name } : null,
        designation: r.designation,
        employmentType: r.employmentType,
        joinedOn: r.joinedOn,
        leftOn: r.leftOn,
        leavingReason: r.leavingReason,
        status: r.leftOn ? ('left' as const) : ('active' as const),
        reportsTo: manager
          ? { id: manager.id, number: manager.number, name: managerNames.get(manager.id) ?? '' }
          : null,
        bank: r.bankAccountLast4
          ? { accountLast4: r.bankAccountLast4, ifsc: r.bankIfsc, name: r.bankName }
          : null,
        emergencyContact: { name: r.emergencyContactName, phone: r.emergencyContactPhone },
        version: r.version,
      };
    });
  }

  // ------------------------------------------------------------------------------------------------ employees
  async list(
    db: Db,
    q: { branchId?: string; departmentId?: string; status: 'active' | 'left' | 'all'; q?: string },
  ) {
    const conditions: (SQL | undefined)[] = [
      q.branchId ? eq(employees.branchId, q.branchId) : undefined,
      q.departmentId ? eq(employees.departmentId, q.departmentId) : undefined,
      q.status === 'active'
        ? isNull(employees.leftOn)
        : q.status === 'left'
          ? isNotNull(employees.leftOn)
          : undefined,
    ];
    if (q.q) {
      const like = `%${q.q.toLowerCase()}%`;
      conditions.push(sql`(lower(${employees.number}) LIKE ${like} OR lower(coalesce(${employees.fullName}, '')) LIKE ${like}
        OR lower(${employees.designation}) LIKE ${like}
        OR EXISTS (SELECT 1 FROM app.memberships m JOIN identity.users u ON u.id = m.user_id
                    WHERE m.id = ${employees.membershipId} AND lower(u.name) LIKE ${like}))`);
    }
    const rows = await db
      .select()
      .from(employees)
      .where(and(...conditions))
      .orderBy(asc(employees.number))
      .limit(1000);
    const cache: ChainCache = new Map();
    const visible: EmployeeRow[] = [];
    for (const r of rows) if (await this.can(db, r, 'employee:view', cache)) visible.push(r);
    return { data: await this.describe(db, visible) };
  }

  async get(db: Db, tenantId: string, id: string) {
    const row = await this.load(db, id, 'employee:view');
    return {
      employee: (await this.describe(db, [row]))[0]!,
      credentials: await this.credentials(db, tenantId, row),
    };
  }

  private async checkPlace(db: Db, branchId: string, departmentId: string | null | undefined) {
    const branch = await this.source.branch(db, branchId);
    if (!branch)
      throw Errors.validation([{ field: 'branchId', code: 'not_found', message: 'Branch not found.' }]);
    if (departmentId) {
      const d = (await this.source.departments(db, [departmentId])).get(departmentId);
      if (!d || d.branchId !== branchId)
        throw Errors.validation([
          { field: 'departmentId', code: 'not_found', message: 'Choose a department of this branch.' },
        ]);
    }
    return branch;
  }

  private async checkManager(db: Db, reportsTo: string | null | undefined, self?: string) {
    if (!reportsTo) return;
    const m = await this.find(db, reportsTo);
    if (!m || m.leftOn || reportsTo === self)
      throw Errors.validation([
        { field: 'reportsTo', code: 'not_found', message: 'Choose a current employee as the manager.' },
      ]);
    // The manager may not report to the employee, directly or through others (m6).
    let next = m.reportsTo;
    for (let i = 0; self && next && i < 50; i++) {
      if (next === self)
        throw Errors.validation([
          { field: 'reportsTo', code: 'loop', message: 'This manager reports to the employee already.' },
        ]);
      next = (await this.find(db, next))?.reportsTo ?? null;
    }
  }

  private bank(account: string | null | undefined) {
    if (account === undefined) return {};
    if (account === null) return { bankAccountEnc: null, bankAccountLast4: null };
    return { bankAccountEnc: this.cipher.encrypt(account), bankAccountLast4: account.slice(-4) };
  }

  async create(db: Db, tenantId: string, input: CreateEmployeeInput) {
    const branch = await this.checkPlace(db, input.branchId, input.departmentId);
    const chain = await this.chain(db, {
      branchId: input.branchId,
      departmentId: input.departmentId ?? null,
    });
    if (!chain) throw Errors.notFound('Branch');
    this.access.assert('employee:manage', chain, 'Employee');
    if (input.membershipId) {
      const m = (await this.source.members(db, [input.membershipId])).get(input.membershipId);
      if (!m)
        throw Errors.validation([
          { field: 'membershipId', code: 'not_found', message: 'Staff user not found.' },
        ]);
    }
    await this.checkManager(db, input.reportsTo);
    const { number } = await this.numbers.issue(db, tenantId, 'employee', input.branchId);
    const actor = actorId();
    let row: EmployeeRow;
    try {
      [row] = (await db
        .insert(employees)
        .values({
          id: newId(),
          tenantId,
          number,
          membershipId: input.membershipId ?? null,
          fullName: input.fullName ?? null,
          phone: input.phone ?? null,
          email: input.email ?? null,
          hospitalId: branch.hospitalId,
          branchId: input.branchId,
          departmentId: input.departmentId ?? null,
          designation: input.designation,
          employmentType: input.employmentType,
          joinedOn: input.joinedOn,
          reportsTo: input.reportsTo ?? null,
          ...this.bank(input.bankAccount),
          bankIfsc: input.bankIfsc ?? null,
          bankName: input.bankName ?? null,
          emergencyContactName: input.emergencyContactName ?? null,
          emergencyContactPhone: input.emergencyContactPhone ?? null,
          createdBy: actor,
          updatedBy: actor,
        })
        .returning()) as [EmployeeRow];
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('This staff user already has an employee record.', { code: 'duplicate' });
      throw e;
    }
    await this.audit.record(db, {
      tenantId,
      action: 'employee.created',
      resourceType: 'employee',
      resourceId: row.id,
      branchId: row.branchId,
      changes: {
        number,
        membershipId: row.membershipId,
        designation: row.designation,
        employmentType: row.employmentType,
        joinedOn: row.joinedOn,
        bankAccount: row.bankAccountLast4 ? 'set' : undefined,
      },
    });
    return (await this.describe(db, [row]))[0]!;
  }

  async update(db: Db, tenantId: string, id: string, version: number, input: UpdateEmployeeInput) {
    const before = await this.load(db, id, 'employee:manage', true);
    if (before.version !== version) throw Errors.versionMismatch();
    if (
      before.membershipId &&
      (input.fullName !== undefined || input.phone !== undefined || input.email !== undefined)
    )
      throw Errors.validation([
        {
          field: 'fullName',
          code: 'from_login',
          message: 'Name and contact details of staff users come from their login.',
        },
      ]);
    const branchId = input.branchId ?? before.branchId;
    const departmentId = input.departmentId !== undefined ? input.departmentId : before.departmentId;
    let hospitalId = before.hospitalId;
    if (input.branchId !== undefined || input.departmentId !== undefined) {
      hospitalId = (await this.checkPlace(db, branchId, departmentId)).hospitalId;
      const chain = await this.chain(db, { branchId, departmentId });
      if (!chain) throw Errors.notFound('Branch');
      this.access.assert('employee:manage', chain, 'Employee');
    }
    if (input.reportsTo !== undefined) await this.checkManager(db, input.reportsTo, id);
    if (input.joinedOn && before.leftOn && input.joinedOn > before.leftOn)
      throw Errors.validation([
        {
          field: 'joinedOn',
          code: 'after_leaving',
          message: 'The joining date must be before the leaving date.',
        },
      ]);
    const { bankAccount, ...rest } = input;
    const [after] = await db
      .update(employees)
      .set({
        ...rest,
        branchId,
        departmentId,
        hospitalId,
        ...this.bank(bankAccount),
        updatedAt: new Date(),
        updatedBy: actorId(),
        version: before.version + 1,
      })
      .where(eq(employees.id, id))
      .returning();
    const changed = Object.keys(input).filter((k) => k !== 'bankAccount');
    await this.audit.record(db, {
      tenantId,
      action: 'employee.updated',
      resourceType: 'employee',
      resourceId: id,
      branchId: after!.branchId,
      changes: {
        fields: changed,
        ...(bankAccount !== undefined && { bankAccount: bankAccount === null ? 'removed' : 'changed' }),
      },
    });
    return (await this.describe(db, [after!]))[0]!;
  }

  async leave(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: { leftOn: string; reason: string },
  ) {
    const before = await this.load(db, id, 'employee:manage', true);
    if (before.version !== version) throw Errors.versionMismatch();
    if (before.leftOn) throw Errors.invalidTransition('This employee has already left.');
    if (input.leftOn < before.joinedOn)
      throw Errors.validation([
        {
          field: 'leftOn',
          code: 'before_joining',
          message: 'The leaving date must be on or after the joining date.',
        },
      ]);
    const [after] = await db
      .update(employees)
      .set({
        leftOn: input.leftOn,
        leavingReason: input.reason,
        updatedAt: new Date(),
        updatedBy: actorId(),
        version: before.version + 1,
      })
      .where(eq(employees.id, id))
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'employee.left',
      resourceType: 'employee',
      resourceId: id,
      branchId: before.branchId,
      changes: { leftOn: input.leftOn },
      reason: input.reason,
    });
    return (await this.describe(db, [after!]))[0]!;
  }

  /** Gives a staff member without a login the login they were later invited to; their own name moves to it. */
  async link(db: Db, tenantId: string, id: string, version: number, membershipId: string) {
    const before = await this.load(db, id, 'employee:manage', true);
    if (before.version !== version) throw Errors.versionMismatch();
    if (before.membershipId) throw Errors.invalidTransition('This employee already has a login.');
    const m = (await this.source.members(db, [membershipId])).get(membershipId);
    if (!m)
      throw Errors.validation([
        { field: 'membershipId', code: 'not_found', message: 'Staff user not found.' },
      ]);
    let after: EmployeeRow;
    try {
      [after] = (await db
        .update(employees)
        .set({
          membershipId,
          fullName: null,
          phone: null,
          email: null,
          updatedAt: new Date(),
          updatedBy: actorId(),
          version: before.version + 1,
        })
        .where(eq(employees.id, id))
        .returning()) as [EmployeeRow];
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('This staff user already has an employee record.', { code: 'duplicate' });
      throw e;
    }
    await this.audit.record(db, {
      tenantId,
      action: 'employee.linked',
      resourceType: 'employee',
      resourceId: id,
      branchId: before.branchId,
      changes: { membershipId },
    });
    return (await this.describe(db, [after]))[0]!;
  }

  // ------------------------------------------------------------------------------------------------ credentials
  private async alertDays(db: Db, tenantId: string) {
    return this.source.setting<number>(db, tenantId, 'hr.credentialAlertDays');
  }

  async describeCredentials(db: Db, tenantId: string, rows: CredentialRow[], people?: EmployeeRow[]) {
    if (!rows.length) return [];
    const owners =
      people ??
      (await db
        .select()
        .from(employees)
        .where(inArray(employees.id, uniq(rows.map((r) => r.employeeId)))));
    const names = await this.names(db, owners);
    const byId = new Map(owners.map((o) => [o.id, o]));
    const today = await this.source.orgToday(db, tenantId);
    const until = addDays(today, await this.alertDays(db, tenantId));
    return rows.map((r) => {
      const owner = byId.get(r.employeeId);
      const state = !r.isActive
        ? ('inactive' as const)
        : !r.expiresOn
          ? ('no_expiry' as const)
          : r.expiresOn < today
            ? ('expired' as const)
            : r.expiresOn <= until
              ? ('expiring' as const)
              : ('valid' as const);
      return {
        id: r.id,
        employee: { id: r.employeeId, number: owner?.number ?? '', name: names.get(r.employeeId) ?? '' },
        kind: r.kind,
        title: r.title,
        number: r.number,
        authority: r.authority,
        issuedOn: r.issuedOn,
        expiresOn: r.expiresOn,
        state,
        isActive: r.isActive,
        version: r.version,
      };
    });
  }

  async credentials(db: Db, tenantId: string, employee: EmployeeRow) {
    const rows = await db
      .select()
      .from(employeeCredentials)
      .where(eq(employeeCredentials.employeeId, employee.id))
      .orderBy(asc(employeeCredentials.expiresOn), asc(employeeCredentials.title));
    return this.describeCredentials(db, tenantId, rows, [employee]);
  }

  async addCredential(db: Db, tenantId: string, employeeId: string, input: CredentialInput) {
    const employee = await this.load(db, employeeId, 'employee:manage');
    const actor = actorId();
    const [row] = await db
      .insert(employeeCredentials)
      .values({
        id: newId(),
        tenantId,
        employeeId,
        kind: input.kind,
        title: input.title,
        number: input.number ?? null,
        authority: input.authority ?? null,
        issuedOn: input.issuedOn ?? null,
        expiresOn: input.expiresOn ?? null,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'employee_credential.added',
      resourceType: 'employee_credential',
      resourceId: row!.id,
      branchId: employee.branchId,
      changes: { employeeId, kind: input.kind, title: input.title, expiresOn: input.expiresOn ?? null },
    });
    return (await this.describeCredentials(db, tenantId, [row!], [employee]))[0]!;
  }

  async updateCredential(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: UpdateCredentialInput,
  ) {
    const [before] = await db
      .select()
      .from(employeeCredentials)
      .where(eq(employeeCredentials.id, id))
      .for('update');
    if (!before) throw Errors.notFound('Credential');
    const employee = await this.load(db, before.employeeId, 'employee:manage').catch(() => {
      throw Errors.notFound('Credential');
    });
    if (before.version !== version) throw Errors.versionMismatch();
    const issuedOn = input.issuedOn !== undefined ? input.issuedOn : before.issuedOn;
    const expiresOn = input.expiresOn !== undefined ? input.expiresOn : before.expiresOn;
    if (issuedOn && expiresOn && expiresOn < issuedOn)
      throw Errors.validation([
        { field: 'expiresOn', code: 'before_issue', message: 'The expiry must be after the issue date.' },
      ]);
    const [after] = await db
      .update(employeeCredentials)
      .set({ ...input, updatedAt: new Date(), updatedBy: actorId(), version: before.version + 1 })
      .where(eq(employeeCredentials.id, id))
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'employee_credential.updated',
      resourceType: 'employee_credential',
      resourceId: id,
      branchId: employee.branchId,
      changes: { fields: Object.keys(input), expiresOn },
    });
    return (await this.describeCredentials(db, tenantId, [after!], [employee]))[0]!;
  }

  /** Active credentials of the branch's employees that expired or expire within the alert window. */
  async expiring(db: Db, tenantId: string, branchId: string) {
    await this.assertBranch(db, branchId, 'employee:view');
    const until = addDays(await this.source.orgToday(db, tenantId), await this.alertDays(db, tenantId));
    const people = await this.inScope(db, { branchId }, 'employee:view');
    const current = people.filter((p) => !p.leftOn);
    if (!current.length) return { data: [] };
    const rows = await db
      .select()
      .from(employeeCredentials)
      .where(
        and(
          inArray(
            employeeCredentials.employeeId,
            current.map((p) => p.id),
          ),
          eq(employeeCredentials.isActive, true),
          lte(employeeCredentials.expiresOn, until),
        ),
      )
      .orderBy(asc(employeeCredentials.expiresOn));
    return { data: await this.describeCredentials(db, tenantId, rows, current) };
  }
}
