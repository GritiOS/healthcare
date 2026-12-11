import { Injectable } from '@nestjs/common';
import type { RegisterTenantInput } from '@hms/contracts';
import { RequestContextStore } from '../../../platform/context';
import type { Db } from '../../../platform/database';
import { addressToColumns } from '../infrastructure/mappers';
import { organizations } from '../infrastructure/schema';
import { BranchesService } from './branches.service';
import { HospitalsService } from './hospitals.service';

export interface ProvisionedStructure {
  organizationId: string;
  hospitalId: string;
  branchId: string;
}

/**
 * Creates the organization with its default hospital and branch (BR-01). Public interface used by the tenants
 * module; must run in a transaction whose tenant context is the new tenant.
 */
@Injectable()
export class OrganizationProvisioningService {
  constructor(
    private readonly hospitals: HospitalsService,
    private readonly branches: BranchesService,
  ) {}

  async provision(db: Db, tenantId: string, input: RegisterTenantInput): Promise<ProvisionedStructure> {
    const actorId = RequestContextStore.get()?.actor?.id ?? null;
    await db.insert(organizations).values({
      id: tenantId,
      tenantId,
      legalName: input.organization.legalName,
      displayName: input.organization.displayName,
      contactEmail: input.organization.contactEmail,
      contactPhone: input.organization.contactPhone,
      website: null,
      ...(addressToColumns(input.organization.address) as {
        addressLine1: string;
        city: string;
        state: string;
        postalCode: string;
        country: string;
      }),
      createdBy: actorId,
      updatedBy: actorId,
    });
    const hospital = await this.hospitals.insert(db, tenantId, input.hospital, { isDefault: true });
    const branch = await this.branches.insert(
      db,
      tenantId,
      { ...input.branch, hospitalId: hospital.id },
      { isDefault: true },
    );
    return { organizationId: tenantId, hospitalId: hospital.id, branchId: branch.id };
  }
}
