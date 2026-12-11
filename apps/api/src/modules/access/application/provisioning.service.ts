import { Injectable } from '@nestjs/common';
import { OWNER_ROLE_KEY } from '@hms/permissions';
import type { Db } from '../../../platform/database';
import type { MailMessage } from '../../../platform/mail';
import { MembersService } from './members.service';
import { RolesService } from './roles.service';

/**
 * Access set-up for a new tenant: system roles and the first owner's invitation (Phase 04 extension of BR-01).
 * Runs inside the registration transaction; the caller sends the returned mail after commit.
 */
@Injectable()
export class AccessProvisioningService {
  constructor(
    private readonly roles: RolesService,
    private readonly members: MembersService,
  ) {}

  async provision(
    db: Db,
    tenantId: string,
    owner: { name: string; email: string },
  ): Promise<{ ownerMembershipId: string; mail: MailMessage[] }> {
    await this.roles.syncTemplates(db, tenantId);
    const ownerRole = await this.roles.byKey(db, OWNER_ROLE_KEY);
    const invited = await this.members.invite(
      db,
      tenantId,
      {
        email: owner.email,
        name: owner.name,
        isPrescriber: false,
        roles: [{ roleId: ownerRole.id, scopeType: 'organization' }],
      },
      { skipAccessChecks: true },
    );
    return { ownerMembershipId: invited.result.id, mail: invited.mail };
  }

  syncTemplates(db: Db, tenantId: string): Promise<void> {
    return this.roles.syncTemplates(db, tenantId);
  }
}
