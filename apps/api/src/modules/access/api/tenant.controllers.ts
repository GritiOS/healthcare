import { Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  createRoleSchema,
  CreateRoleInput,
  inviteUserSchema,
  InviteUserInput,
  memberListQuerySchema,
  memberListSchema,
  memberSchema,
  memberStatusChangeSchema,
  permissionListSchema,
  roleAssignmentInputSchema,
  RoleAssignmentInput,
  roleListSchema,
  roleSchema,
  supportDecisionSchema,
  supportGrantListSchema,
  supportGrantSchema,
  updateMembershipSchema,
  UpdateMembershipInput,
  updateRoleSchema,
  UpdateRoleInput,
  ssoConnectionInputSchema,
  ssoConnectionResponseSchema,
} from '@hms/contracts';
import { z } from 'zod';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { ApiContract, IfMatchVersion, ZBody, ZQuery } from '../../../platform/http';
import { MailService } from '../../../platform/mail';
import { MembersService } from '../application/members.service';
import { RolesService } from '../application/roles.service';
import { SessionsService } from '../application/sessions.service';
import { SupportAccessService } from '../application/support-access.service';
import { SsoService } from '../application/sso.service';

const uuid = new ParseUUIDPipe({ errorHttpStatusCode: 404 });

@ApiTags('Users')
@TenantApi()
@Controller('api/v1/users')
export class UsersController {
  constructor(
    private readonly db: DatabaseService,
    private readonly members: MembersService,
    private readonly sessions: SessionsService,
    private readonly mail: MailService,
  ) {}

  private tx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
    return this.db.tenantTransaction(RequestContextStore.requireTenantId(), fn);
  }

  @Get()
  @RequirePermission('user:view')
  @ApiContract({
    summary: 'List staff users visible to the caller',
    query: memberListQuerySchema,
    response: memberListSchema,
  })
  list(@ZQuery(memberListQuerySchema) q: z.infer<typeof memberListQuerySchema>) {
    return this.tx((db) => this.members.list(db, q));
  }

  @Post('invitations')
  @RequirePermission('user:create')
  @ApiContract({
    summary: 'Invite a staff user with scoped roles',
    body: inviteUserSchema,
    response: memberSchema,
    status: 201,
  })
  async invite(@ZBody(inviteUserSchema) body: InviteUserInput) {
    const tenantId = RequestContextStore.requireTenantId();
    const r = await this.db.tenantTransaction(tenantId, (db) => this.members.invite(db, tenantId, body));
    for (const m of r.mail) await this.mail.send(m);
    return r.result;
  }

  @Get(':id')
  @RequirePermission('user:view')
  @ApiContract({ summary: 'Get a staff user', response: memberSchema })
  get(@Param('id', uuid) id: string) {
    return this.tx((db) => this.members.get(db, id));
  }

  @Patch(':id')
  @RequirePermission('user:edit')
  @ApiContract({
    summary: 'Update staff profile fields',
    body: updateMembershipSchema,
    response: memberSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateMembershipSchema) body: UpdateMembershipInput,
    @IfMatchVersion() version: number,
  ) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.tx((db) => this.members.update(db, tenantId, id, body, version));
  }

  @Post(':id/invitations')
  @HttpCode(200)
  @RequirePermission('user:create')
  @ApiContract({ summary: 'Re-send a pending invitation', response: memberSchema })
  async resend(@Param('id', uuid) id: string) {
    const tenantId = RequestContextStore.requireTenantId();
    const r = await this.db.tenantTransaction(tenantId, (db) =>
      this.members.resendInvitation(db, tenantId, id),
    );
    for (const m of r.mail) await this.mail.send(m);
    return r.result;
  }

  @Post(':id/suspend')
  @HttpCode(200)
  @RequirePermission('user:edit')
  @ApiContract({
    summary: 'Suspend a user in this organization (signs them out here)',
    body: memberStatusChangeSchema,
    response: memberSchema,
  })
  async suspend(
    @Param('id', uuid) id: string,
    @ZBody(memberStatusChangeSchema) body: { reason: string },
    @IfMatchVersion() version: number,
  ) {
    const tenantId = RequestContextStore.requireTenantId();
    const member = await this.tx((db) =>
      this.members.setStatus(db, tenantId, id, 'suspend', body.reason, version),
    );
    await this.sessions.revokeWhere({ membershipId: id }, 'membership_suspended');
    return member;
  }

  @Post(':id/reactivate')
  @HttpCode(200)
  @RequirePermission('user:edit')
  @ApiContract({
    summary: 'Reactivate a suspended user',
    body: memberStatusChangeSchema,
    response: memberSchema,
  })
  reactivate(
    @Param('id', uuid) id: string,
    @ZBody(memberStatusChangeSchema) body: { reason: string },
    @IfMatchVersion() version: number,
  ) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.tx((db) => this.members.setStatus(db, tenantId, id, 'reactivate', body.reason, version));
  }

  @Post(':id/role-assignments')
  @RequirePermission('user:edit')
  @ApiContract({
    summary: 'Assign a role at a scope',
    body: roleAssignmentInputSchema,
    response: memberSchema,
    status: 201,
  })
  assign(@Param('id', uuid) id: string, @ZBody(roleAssignmentInputSchema) body: RoleAssignmentInput) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.tx((db) => this.members.addAssignment(db, tenantId, id, body));
  }

  @Delete(':id/role-assignments/:assignmentId')
  @RequirePermission('user:edit')
  @ApiContract({ summary: 'Remove a role assignment', response: memberSchema })
  unassign(@Param('id', uuid) id: string, @Param('assignmentId', uuid) assignmentId: string) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.tx((db) => this.members.removeAssignment(db, tenantId, id, assignmentId));
  }
}

@ApiTags('Roles')
@TenantApi()
@Controller('api/v1')
export class RolesController {
  constructor(
    private readonly db: DatabaseService,
    private readonly roles: RolesService,
  ) {}

  @Get('permissions')
  @RequirePermission('role:view')
  @ApiContract({ summary: 'Permission catalogue', response: permissionListSchema })
  permissions() {
    return { data: this.roles.catalogue() };
  }

  @Get('roles')
  @RequirePermission('role:view')
  @ApiContract({ summary: 'List roles', response: roleListSchema })
  async list() {
    const tenantId = RequestContextStore.requireTenantId();
    return { data: await this.db.tenantTransaction(tenantId, (db) => this.roles.list(db)) };
  }

  @Get('roles/:id')
  @RequirePermission('role:view')
  @ApiContract({ summary: 'Get a role', response: roleSchema })
  get(@Param('id', uuid) id: string) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => this.roles.get(db, id));
  }

  @Post('roles')
  @RequirePermission('role:create')
  @ApiContract({ summary: 'Create a custom role', body: createRoleSchema, response: roleSchema, status: 201 })
  create(@ZBody(createRoleSchema) body: CreateRoleInput) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => this.roles.create(db, tenantId, body));
  }

  @Patch('roles/:id')
  @RequirePermission('role:edit')
  @ApiContract({ summary: 'Update a custom role', body: updateRoleSchema, response: roleSchema })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateRoleSchema) body: UpdateRoleInput,
    @IfMatchVersion() version: number,
  ) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => this.roles.update(db, tenantId, id, body, version));
  }

  @Delete('roles/:id')
  @HttpCode(204)
  @RequirePermission('role:delete')
  @ApiContract({ summary: 'Delete an unused custom role', status: 204 })
  async remove(@Param('id', uuid) id: string, @IfMatchVersion() version: number): Promise<void> {
    const tenantId = RequestContextStore.requireTenantId();
    await this.db.tenantTransaction(tenantId, (db) => this.roles.remove(db, tenantId, id, version));
  }
}

@ApiTags('Support access')
@TenantApi()
@Controller('api/v1/support-access')
export class TenantSupportAccessController {
  constructor(
    private readonly db: DatabaseService,
    private readonly support: SupportAccessService,
  ) {}

  @Get()
  @RequirePermission('support_access:approve')
  @ApiContract({ summary: 'Support access requests for this organization', response: supportGrantListSchema })
  async list() {
    const tenantId = RequestContextStore.requireTenantId();
    return { data: await this.db.tenantTransaction(tenantId, (db) => this.support.list(db)) };
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission('support_access:approve')
  @ApiContract({
    summary: 'Approve a support access request (starts now)',
    body: supportDecisionSchema,
    response: supportGrantSchema,
  })
  approve(
    @Param('id', uuid) id: string,
    @ZBody(supportDecisionSchema) body: { reason?: string },
    @IfMatchVersion() version: number,
  ) {
    return this.decide(id, 'approve', body.reason, version);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermission('support_access:approve')
  @ApiContract({
    summary: 'Reject a support access request',
    body: supportDecisionSchema,
    response: supportGrantSchema,
  })
  reject(
    @Param('id', uuid) id: string,
    @ZBody(supportDecisionSchema) body: { reason?: string },
    @IfMatchVersion() version: number,
  ) {
    return this.decide(id, 'reject', body.reason, version);
  }

  @Post(':id/revoke')
  @HttpCode(200)
  @RequirePermission('support_access:approve')
  @ApiContract({
    summary: 'Revoke approved support access immediately',
    body: supportDecisionSchema,
    response: supportGrantSchema,
  })
  async revoke(
    @Param('id', uuid) id: string,
    @ZBody(supportDecisionSchema) body: { reason?: string },
    @IfMatchVersion() version: number,
  ) {
    const grant = await this.decide(id, 'revoke', body.reason, version);
    await this.support.endSessions(id);
    return grant;
  }

  private async decide(
    id: string,
    decision: 'approve' | 'reject' | 'revoke',
    reason: string | undefined,
    version: number,
  ) {
    const tenantId = RequestContextStore.requireTenantId();
    const row = await this.db.tenantTransaction(tenantId, (db) =>
      this.support.decide(db, tenantId, id, decision, reason, version),
    );
    return this.support.toPublic(row);
  }
}

/** R16-20: the organization's single sign-on connection (Enterprise plans; organization-wide `sso:manage`). */
@ApiTags('Users & roles')
@TenantApi()
@Controller('api/v1/sso-connection')
export class SsoConnectionController {
  constructor(
    private readonly db: DatabaseService,
    private readonly entitlements: EntitlementService,
    private readonly sso: SsoService,
  ) {}

  private async entitled(): Promise<string> {
    const tenantId = RequestContextStore.requireTenantId();
    await this.db.tenantTransaction(tenantId, (db) =>
      this.entitlements.assertFeature(db, tenantId, 'module.sso'),
    );
    return tenantId;
  }

  @Get()
  @RequirePermission('sso:manage')
  @ApiContract({
    summary:
      'The OpenID Connect connection (the client secret is never returned) and the redirect address to register',
    response: ssoConnectionResponseSchema,
  })
  async get() {
    return this.sso.get(await this.entitled());
  }

  @Put()
  @RequirePermission('sso:manage')
  @ApiContract({
    summary:
      'Save the connection: issuer, client, secret (write-only), email domains, password sign-in policy',
    body: ssoConnectionInputSchema,
    response: ssoConnectionResponseSchema,
  })
  async put(@ZBody(ssoConnectionInputSchema) body: z.infer<typeof ssoConnectionInputSchema>) {
    return this.sso.put(await this.entitled(), body);
  }
}
