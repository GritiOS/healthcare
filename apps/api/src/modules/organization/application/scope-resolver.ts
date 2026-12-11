import { Injectable } from '@nestjs/common';
import type { SettingScopeType } from '@hms/contracts';
import { eq } from 'drizzle-orm';
import type { Db } from '../../../platform/database';
import type { ScopeChain, ScopeResolver } from '../../../platform/settings';
import { branches, hospitals, organizations } from '../infrastructure/schema';

/** Resolves organization/hospital/branch ancestry for the settings service. */
@Injectable()
export class OrganizationScopeResolver implements ScopeResolver {
  async resolve(
    db: Db,
    tenantId: string,
    scopeType: SettingScopeType,
    scopeId: string,
  ): Promise<ScopeChain | null> {
    switch (scopeType) {
      case 'organization': {
        const [row] = await db
          .select({ id: organizations.id })
          .from(organizations)
          .where(eq(organizations.id, scopeId));
        return row && row.id === tenantId ? { organizationId: tenantId } : null;
      }
      case 'hospital': {
        const [row] = await db.select({ id: hospitals.id }).from(hospitals).where(eq(hospitals.id, scopeId));
        return row ? { organizationId: tenantId, hospitalId: row.id } : null;
      }
      case 'branch': {
        const [row] = await db
          .select({ id: branches.id, hospitalId: branches.hospitalId })
          .from(branches)
          .where(eq(branches.id, scopeId));
        return row ? { organizationId: tenantId, hospitalId: row.hospitalId, branchId: row.id } : null;
      }
    }
  }
}
