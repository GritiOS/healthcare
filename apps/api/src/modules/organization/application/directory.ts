import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../../../platform/database';
import { columnsToAddress } from '../infrastructure/mappers';
import { hospitals, organizations } from '../infrastructure/schema';

export interface BillingProfile {
  legalName: string;
  displayName: string;
  gstin: string | null;
  email: string;
  address: string;
}

/** Read-only organization details for other modules (public interface). Run inside the tenant's context. */
@Injectable()
export class OrganizationDirectory {
  async billingProfile(db: Db, tenantId: string): Promise<BillingProfile | null> {
    const [org] = await db.select().from(organizations).where(eq(organizations.id, tenantId));
    if (!org) return null;
    const [defaultHospital] = await db
      .select({ gstin: hospitals.gstin })
      .from(hospitals)
      .where(and(eq(hospitals.tenantId, tenantId), eq(hospitals.isDefault, true)));
    const a = columnsToAddress(org);
    return {
      legalName: org.legalName,
      displayName: org.displayName,
      gstin: defaultHospital?.gstin ?? null,
      email: org.contactEmail,
      address: a ? [a.line1, a.line2, a.city, a.state, a.postalCode].filter(Boolean).join(', ') : '',
    };
  }
}
