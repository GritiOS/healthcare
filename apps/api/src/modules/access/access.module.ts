import { Module, OnModuleInit } from '@nestjs/common';
import { and, count, eq } from 'drizzle-orm';
import { UsageRegistry } from '../../platform/usage';
import { memberships } from './infrastructure/schema';
import { SettingsModule } from '../../platform/settings';
import { AuthController } from './api/auth.controller';
import { PlatformSupportAccessController, PlatformUsersController } from './api/platform.controllers';
import {
  RolesController,
  SsoConnectionController,
  TenantSupportAccessController,
  UsersController,
} from './api/tenant.controllers';
import { SsoService } from './application/sso.service';
import { AccessCache } from './application/access-cache';
import { AccessResolver } from './application/access-resolver';
import { AuthService } from './application/auth.service';
import { InvitationsService } from './application/invitations.service';
import { MailTemplates } from './application/mail-templates';
import { MembersService } from './application/members.service';
import { PlatformUsersService } from './application/platform-users.service';
import { AccessProvisioningService } from './application/provisioning.service';
import { RolesService } from './application/roles.service';
import { SessionsService } from './application/sessions.service';
import { StaffDirectory } from './application/staff-directory';
import { SupportAccessService } from './application/support-access.service';
import { RoleTemplateSyncJob } from './application/template-sync.job';

/** User & Access Management (catalog module C): authentication, staff users, roles, support access. */
@Module({
  imports: [SettingsModule],
  controllers: [
    AuthController,
    UsersController,
    RolesController,
    TenantSupportAccessController,
    SsoConnectionController,
    PlatformUsersController,
    PlatformSupportAccessController,
  ],
  providers: [
    AccessCache,
    AccessResolver,
    AuthService,
    SessionsService,
    SsoService,
    MembersService,
    InvitationsService,
    RolesService,
    SupportAccessService,
    PlatformUsersService,
    AccessProvisioningService,
    MailTemplates,
    RoleTemplateSyncJob,
    StaffDirectory,
  ],
  exports: [
    StaffDirectory,
    AccessResolver,
    AccessProvisioningService,
    PlatformUsersService,
    AuthService,
    RoleTemplateSyncJob,
  ],
})
export class AccessModule implements OnModuleInit {
  constructor(private readonly usage: UsageRegistry) {}

  /** Usage gauges for the subscription engine: active prescribers and other active staff (AR-08). */
  onModuleInit(): void {
    for (const [metric, prescriber] of [
      ['doctors', true],
      ['staff_users', false],
    ] as const) {
      this.usage.registerGauge(metric, async (db) =>
        Number(
          (
            await db
              .select({ n: count() })
              .from(memberships)
              .where(and(eq(memberships.status, 'active'), eq(memberships.isPrescriber, prescriber)))
          )[0]?.n ?? 0,
        ),
      );
    }
  }
}
