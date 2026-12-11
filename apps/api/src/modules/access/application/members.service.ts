import { Inject, Injectable } from '@nestjs/common';
import type { InviteUserInput, Member, RoleAssignmentInput, UpdateMembershipInput } from '@hms/contracts';
import { OWNER_ROLE_KEY } from '@hms/permissions';
import { and, asc, eq, gt, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { AuditService, diffChanges } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { ENV, Env } from '../../../platform/config';
import { RequestContextStore } from '../../../platform/context';
import { hashToken, randomToken } from '../../../platform/crypto';
import { Db, newId } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { OutboxService } from '../../../platform/events';
import { Cursor, Errors, page } from '../../../platform/http';
import type { MailMessage } from '../../../platform/mail';
import { SCOPE_RESOLVER, ScopeChain, ScopeResolver, ScopeType } from '../../../platform/scopes';
import { invitations, memberships, roleAssignments, roles, users } from '../infrastructure/schema';
import { AccessCache } from './access-cache';
import { MailTemplates } from './mail-templates';
import { RolesService } from './roles.service';

const INVITATION_DAYS = 7;

export interface WithMail<T> {
  result: T;
  /** Sent by the caller after the transaction commits. */
  mail: MailMessage[];
}

/** Staff users of a tenant: invitations, profile, status and scoped role assignments (AR-03, AR-06, AR-08). */
@Injectable()
export class MembersService {
  constructor(
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly access: AccessService,
    private readonly entitlements: EntitlementService,
    private readonly roles: RolesService,
    private readonly cache: AccessCache,
    private readonly templates: MailTemplates,
    @Inject(SCOPE_RESOLVER) private readonly scopes: ScopeResolver,
    @Inject(ENV) private readonly env: Env,
  ) {}

  // ------------------------------------------------------------------------------------------- queries

  async list(db: Db, q: { status?: string; search?: string; cursor?: string; limit: number }) {
    const visible = await this.visibleMembershipIds(db, 'user:view');
    if (visible && visible.length === 0) return page([], q.limit);
    const after = Cursor.decode(q.cursor);
    const pattern = q.search ? `%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : undefined;
    const rows = await db
      .select({ m: memberships, u: users })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          visible ? inArray(memberships.id, visible) : undefined,
          q.status ? eq(memberships.status, q.status) : undefined,
          pattern ? or(ilike(users.name, pattern), ilike(users.email, pattern)) : undefined,
          after ? gt(memberships.id, after) : undefined,
        ),
      )
      .orderBy(asc(memberships.id))
      .limit(q.limit + 1);
    const members = await this.toMembers(db, rows);
    return page(members, q.limit);
  }

  async get(db: Db, id: string): Promise<Member> {
    const visible = await this.visibleMembershipIds(db, 'user:view');
    if (visible && !visible.includes(id)) throw Errors.notFound('User');
    const rows = await db
      .select({ m: memberships, u: users })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.id, id));
    if (!rows.length) throw Errors.notFound('User');
    return (await this.toMembers(db, rows))[0]!;
  }

  // ------------------------------------------------------------------------------------------- commands

  async invite(
    db: Db,
    tenantId: string,
    input: InviteUserInput,
    opts: { skipAccessChecks?: boolean } = {},
  ): Promise<WithMail<Member>> {
    const resolved = await this.resolveAssignments(
      db,
      tenantId,
      input.roles,
      opts.skipAccessChecks ? null : 'grant',
    );
    const userId = (
      await db.execute<{ id: string }>(sql`SELECT identity.ensure_user(${input.email}, ${input.name}) AS id`)
    ).rows[0]!.id;
    const [existing] = await db
      .select({ id: memberships.id })
      .from(memberships)
      .where(eq(memberships.userId, userId));
    if (existing)
      throw Errors.conflict('This person is already a member of the organization.', {
        membershipId: existing.id,
      });
    const actorId = opts.skipAccessChecks ? null : (RequestContextStore.get()?.actor?.id ?? null);
    const membershipId = newId();
    await db.insert(memberships).values({
      id: membershipId,
      tenantId,
      userId,
      status: 'invited',
      isPrescriber: input.isPrescriber,
      designation: input.designation ?? null,
      employeeCode: input.employeeCode ?? null,
      createdBy: actorId,
      updatedBy: actorId,
    });
    for (const a of resolved) {
      await db.insert(roleAssignments).values({
        id: newId(),
        tenantId,
        membershipId,
        roleId: a.roleId,
        scopeType: a.scopeType,
        scopeId: a.scopeId,
        createdBy: actorId,
      });
    }
    const mail = await this.issueInvitation(
      db,
      tenantId,
      membershipId,
      { email: input.email, name: input.name },
      actorId,
    );
    await this.audit.record(db, {
      tenantId,
      action: 'user.invited',
      resourceType: 'membership',
      resourceId: membershipId,
      changes: {
        roles: resolved.map((r) => `${r.roleKey}@${r.scopeType}:${r.scopeId}`),
        isPrescriber: input.isPrescriber,
      },
    });
    await this.outbox.add(db, {
      tenantId,
      type: 'user.invited',
      aggregateType: 'membership',
      aggregateId: membershipId,
      payload: { membershipId },
    });
    return { result: await this.getUnchecked(db, membershipId), mail: [mail] };
  }

  async resendInvitation(db: Db, tenantId: string, id: string): Promise<WithMail<Member>> {
    const member = await this.get(db, id);
    this.assertCanManage(member);
    if (member.status !== 'invited')
      throw Errors.invalidTransition('Only pending invitations can be re-sent.');
    const mail = await this.issueInvitation(
      db,
      tenantId,
      id,
      { email: member.email, name: member.name },
      RequestContextStore.get()?.actor?.id ?? null,
    );
    await this.audit.record(db, {
      tenantId,
      action: 'user.invitation_resent',
      resourceType: 'membership',
      resourceId: id,
    });
    return { result: member, mail: [mail] };
  }

  async update(
    db: Db,
    tenantId: string,
    id: string,
    input: UpdateMembershipInput,
    expectedVersion: number,
  ): Promise<Member> {
    const before = await this.get(db, id);
    this.assertCanManage(before);
    if (input.isPrescriber === true && !before.isPrescriber && before.status === 'active') {
      await this.assertLimit(db, tenantId, true);
    }
    const [row] = await db
      .update(memberships)
      .set({
        ...(input.designation !== undefined && { designation: input.designation }),
        ...(input.employeeCode !== undefined && { employeeCode: input.employeeCode }),
        ...(input.isPrescriber !== undefined && { isPrescriber: input.isPrescriber }),
        version: sql`${memberships.version} + 1`,
        updatedAt: new Date(),
        updatedBy: RequestContextStore.get()?.actor?.id ?? null,
      })
      .where(and(eq(memberships.id, id), eq(memberships.version, expectedVersion)))
      .returning();
    if (!row) throw Errors.versionMismatch();
    const after = await this.getUnchecked(db, id);
    await this.audit.record(db, {
      tenantId,
      action: 'user.updated',
      resourceType: 'membership',
      resourceId: id,
      changes: diffChanges(before, after, ['designation', 'employeeCode', 'isPrescriber']),
    });
    return after;
  }

  /** Suspension revokes the member's sessions for this tenant (AR-05); returns ids for the caller to revoke. */
  async setStatus(
    db: Db,
    tenantId: string,
    id: string,
    action: 'suspend' | 'reactivate',
    reason: string,
    expectedVersion: number,
  ) {
    const before = await this.get(db, id);
    this.assertCanManage(before);
    if (RequestContextStore.get()?.membershipId === id)
      throw Errors.invalidTransition('You cannot change your own status.');
    if (action === 'suspend') {
      if (before.status !== 'active' && before.status !== 'invited')
        throw Errors.invalidTransition('User is already suspended.');
      if (before.status === 'active') await this.assertNotLastOwner(db, id);
    } else {
      if (before.status !== 'suspended')
        throw Errors.invalidTransition('Only suspended users can be reactivated.');
      await this.assertLimit(db, tenantId, before.isPrescriber);
    }
    const next = action === 'suspend' ? 'suspended' : before.joinedAt ? 'active' : 'invited';
    const [row] = await db
      .update(memberships)
      .set({
        status: next,
        statusReason: reason,
        version: sql`${memberships.version} + 1`,
        updatedAt: new Date(),
        updatedBy: RequestContextStore.get()?.actor?.id ?? null,
      })
      .where(and(eq(memberships.id, id), eq(memberships.version, expectedVersion)))
      .returning();
    if (!row) throw Errors.versionMismatch();
    if (action === 'suspend') {
      await db
        .update(invitations)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(invitations.membershipId, id),
            isNull(invitations.acceptedAt),
            isNull(invitations.revokedAt),
          ),
        );
    }
    await this.cache.bump(tenantId);
    await this.audit.record(db, {
      tenantId,
      action: action === 'suspend' ? 'user.suspended' : 'user.reactivated',
      resourceType: 'membership',
      resourceId: id,
      reason,
      changes: { status: { from: before.status, to: next } },
    });
    await this.outbox.add(db, {
      tenantId,
      type: `user.${action === 'suspend' ? 'suspended' : 'reactivated'}`,
      aggregateType: 'membership',
      aggregateId: id,
      payload: { membershipId: id },
    });
    return this.getUnchecked(db, id);
  }

  async addAssignment(db: Db, tenantId: string, id: string, input: RoleAssignmentInput): Promise<Member> {
    const member = await this.get(db, id);
    this.assertCanManage(member, false);
    const [a] = await this.resolveAssignments(db, tenantId, [input], 'grant');
    const inserted = await db
      .insert(roleAssignments)
      .values({
        id: newId(),
        tenantId,
        membershipId: id,
        roleId: a!.roleId,
        scopeType: a!.scopeType,
        scopeId: a!.scopeId,
        createdBy: RequestContextStore.get()?.actor?.id ?? null,
      })
      .onConflictDoNothing()
      .returning({ id: roleAssignments.id });
    if (!inserted.length) throw Errors.conflict('The user already has this role at this scope.');
    await this.cache.bump(tenantId);
    await this.audit.record(db, {
      tenantId,
      action: 'user.role_assigned',
      resourceType: 'membership',
      resourceId: id,
      changes: { role: a!.roleKey, scopeType: a!.scopeType, scopeId: a!.scopeId },
    });
    return this.getUnchecked(db, id);
  }

  async removeAssignment(db: Db, tenantId: string, id: string, assignmentId: string): Promise<Member> {
    const member = await this.get(db, id);
    this.assertCanManage(member, false);
    const assignment = member.assignments.find((a) => a.id === assignmentId);
    if (!assignment) throw Errors.notFound('Role assignment');
    const chain = await this.scopes.resolve(
      db,
      tenantId,
      assignment.scopeType as ScopeType,
      assignment.scopeId,
    );
    if (chain) await this.assertCanGrant(db, assignment.roleId, assignment.roleKey, chain);
    if (assignment.roleKey === OWNER_ROLE_KEY && member.status === 'active')
      await this.assertNotLastOwner(db, id);
    if (member.assignments.length === 1 && member.status === 'active') {
      throw Errors.invalidTransition('An active user needs at least one role. Suspend the user instead.');
    }
    await db.delete(roleAssignments).where(eq(roleAssignments.id, assignmentId));
    await this.cache.bump(tenantId);
    await this.audit.record(db, {
      tenantId,
      action: 'user.role_removed',
      resourceType: 'membership',
      resourceId: id,
      changes: { role: assignment.roleKey, scopeType: assignment.scopeType, scopeId: assignment.scopeId },
    });
    return this.getUnchecked(db, id);
  }

  /** Called on invitation acceptance; counts against limits (AR-08). */
  async assertLimit(db: Db, tenantId: string, prescriber: boolean): Promise<void> {
    const [{ n }] = (
      await db.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM app.memberships WHERE status = 'active' AND is_prescriber = ${prescriber}`,
      )
    ).rows as [{ n: number }];
    await this.entitlements.assertCanAdd(db, tenantId, prescriber ? 'doctors' : 'staff_users', n);
  }

  // ------------------------------------------------------------------------------------------- rules

  /**
   * Escalation prevention (§3 of the Phase 04 instructions): the actor must be able to edit users at the target
   * scope and hold every permission of the role there; only owners grant or remove the owner role.
   */
  private async assertCanGrant(db: Db, roleId: string, roleKey: string, chain: ScopeChain): Promise<void> {
    const access = RequestContextStore.requireAccess();
    if (!access.covers('user:edit', chain)) throw Errors.permissionDenied();
    const missing = (await this.roles.permissionsOf(db, roleId)).filter((p) => !access.covers(p, chain));
    if (missing.length) {
      throw Errors.validation([
        {
          field: 'roleId',
          code: 'escalation',
          message: `You cannot grant this role: you lack ${missing.slice(0, 5).join(', ')} at this scope.`,
        },
      ]);
    }
    if (roleKey === OWNER_ROLE_KEY && !(await this.actorIsOwner(db))) {
      throw Errors.validation([
        { field: 'roleId', code: 'owner_only', message: 'Only an owner can grant or remove the owner role.' },
      ]);
    }
  }

  private async resolveAssignments(
    db: Db,
    tenantId: string,
    list: RoleAssignmentInput[],
    mode: 'grant' | null,
  ) {
    const out: { roleId: string; roleKey: string; scopeType: ScopeType; scopeId: string }[] = [];
    for (const [i, a] of list.entries()) {
      const scopeId = a.scopeType === 'organization' ? tenantId : a.scopeId;
      if (!scopeId)
        throw Errors.validation([
          { field: `roles.${i}.scopeId`, code: 'required', message: 'Choose where the role applies.' },
        ]);
      const [role] = await db.select().from(roles).where(eq(roles.id, a.roleId));
      if (!role)
        throw Errors.validation([
          { field: `roles.${i}.roleId`, code: 'not_found', message: 'Role not found.' },
        ]);
      const chain = await this.scopes.resolve(db, tenantId, a.scopeType, scopeId);
      if (!chain)
        throw Errors.validation([
          { field: `roles.${i}.scopeId`, code: 'not_found', message: 'Scope not found.' },
        ]);
      if (mode === 'grant') await this.assertCanGrant(db, role.id, role.key, chain);
      out.push({ roleId: role.id, roleKey: role.key, scopeType: a.scopeType, scopeId });
    }
    return out;
  }

  /** The actor may manage a member if user:edit covers every scope the member is assigned to. */
  private assertCanManage(member: Member, requireAll = true): void {
    const access = RequestContextStore.requireAccess();
    const tenantId = RequestContextStore.requireTenantId();
    if (access.covers('user:edit', { organizationId: tenantId })) return;
    const ok =
      member.assignments.length > 0 &&
      (requireAll
        ? member.assignments.every((a) => this.coveredByChainCache(a))
        : member.assignments.some((a) => this.coveredByChainCache(a)));
    if (!ok) throw Errors.permissionDenied();
  }

  private chainCache = new WeakMap<object, ScopeChain>();
  private coveredByChainCache(a: Member['assignments'][number]): boolean {
    const chain = this.chainCache.get(a);
    return !!chain && RequestContextStore.requireAccess().covers('user:edit', chain);
  }

  private async actorIsOwner(db: Db): Promise<boolean> {
    const membershipId = RequestContextStore.get()?.membershipId;
    if (!membershipId) return false;
    const rows = await db
      .select({ id: roleAssignments.id })
      .from(roleAssignments)
      .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
      .where(and(eq(roleAssignments.membershipId, membershipId), eq(roles.key, OWNER_ROLE_KEY)));
    return rows.length > 0;
  }

  private async assertNotLastOwner(db: Db, membershipId: string): Promise<void> {
    const owners = await db
      .selectDistinct({ id: memberships.id })
      .from(memberships)
      .innerJoin(roleAssignments, eq(roleAssignments.membershipId, memberships.id))
      .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
      .where(and(eq(roles.key, OWNER_ROLE_KEY), eq(memberships.status, 'active')));
    if (owners.length === 1 && owners[0]!.id === membershipId) {
      throw Errors.invalidTransition('The organization must keep at least one active owner.');
    }
  }

  /** Membership ids visible to the actor, or null for all. */
  private async visibleMembershipIds(db: Db, permission: string): Promise<string[] | null> {
    const filter = await this.access.listFilter(db, permission);
    if (filter.all) return null;
    const scopeIds = [...filter.hospitalIds, ...filter.branchIds, ...filter.departmentIds];
    if (!scopeIds.length) return [];
    const rows = await db
      .selectDistinct({ id: roleAssignments.membershipId })
      .from(roleAssignments)
      .where(inArray(roleAssignments.scopeId, scopeIds));
    return rows.map((r) => r.id);
  }

  private async issueInvitation(
    db: Db,
    tenantId: string,
    membershipId: string,
    to: { email: string; name: string },
    actorId: string | null,
  ) {
    await db
      .update(invitations)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(invitations.membershipId, membershipId),
          isNull(invitations.acceptedAt),
          isNull(invitations.revokedAt),
        ),
      );
    const token = randomToken();
    await db.insert(invitations).values({
      id: newId(),
      tenantId,
      membershipId,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + INVITATION_DAYS * 86_400_000),
      createdBy: actorId,
    });
    const names = await this.scopes.names(db, [{ type: 'organization', id: tenantId }]);
    return this.templates.invitation(
      to,
      names.get(`organization:${tenantId}`) ?? 'your organization',
      `${this.env.WEB_APP_URL}/accept-invitation?token=${token}`,
    );
  }

  async getUnchecked(db: Db, id: string): Promise<Member> {
    const rows = await db
      .select({ m: memberships, u: users })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.id, id));
    if (!rows.length) throw Errors.notFound('User');
    return (await this.toMembers(db, rows))[0]!;
  }

  private async toMembers(
    db: Db,
    rows: { m: typeof memberships.$inferSelect; u: typeof users.$inferSelect }[],
  ): Promise<Member[]> {
    if (!rows.length) return [];
    const tenantId = rows[0]!.m.tenantId;
    const assignments = await db
      .select({ a: roleAssignments, r: roles })
      .from(roleAssignments)
      .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
      .where(
        inArray(
          roleAssignments.membershipId,
          rows.map((r) => r.m.id),
        ),
      );
    const names = await this.scopes.names(
      db,
      assignments.map((x) => ({ type: x.a.scopeType as ScopeType, id: x.a.scopeId })),
    );
    const chains = new Map<string, ScopeChain | null>();
    for (const x of assignments) {
      const k = `${x.a.scopeType}:${x.a.scopeId}`;
      if (!chains.has(k))
        chains.set(k, await this.scopes.resolve(db, tenantId, x.a.scopeType as ScopeType, x.a.scopeId));
    }
    return rows.map(({ m, u }) => ({
      id: m.id,
      userId: u.id,
      email: u.email,
      name: u.name,
      status: m.status as Member['status'],
      statusReason: m.statusReason,
      isPrescriber: m.isPrescriber,
      designation: m.designation,
      employeeCode: m.employeeCode,
      joinedAt: m.joinedAt?.toISOString() ?? null,
      assignments: assignments
        .filter((x) => x.a.membershipId === m.id)
        .map((x) => {
          const item = {
            id: x.a.id,
            roleId: x.r.id,
            roleKey: x.r.key,
            roleName: x.r.name,
            scopeType: x.a.scopeType as Member['assignments'][number]['scopeType'],
            scopeId: x.a.scopeId,
            scopeName: names.get(`${x.a.scopeType}:${x.a.scopeId}`) ?? '—',
          };
          const chain = chains.get(`${x.a.scopeType}:${x.a.scopeId}`);
          if (chain) this.chainCache.set(item, chain);
          return item;
        }),
      createdAt: m.createdAt.toISOString(),
      updatedAt: m.updatedAt.toISOString(),
      version: m.version,
    }));
  }
}
