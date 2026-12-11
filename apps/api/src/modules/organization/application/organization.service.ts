import { Injectable } from '@nestjs/common';
import type { Organization, UpdateOrganizationInput } from '@hms/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { AuditService, diffChanges } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import type { Db } from '../../../platform/database';
import { OutboxService } from '../../../platform/events';
import { Errors } from '../../../platform/http';
import { addressToColumns, toOrganization } from '../infrastructure/mappers';
import { organizations } from '../infrastructure/schema';

@Injectable()
export class OrganizationService {
  constructor(
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly access: AccessService,
  ) {}

  async get(db: Db, tenantId: string): Promise<Organization> {
    const [row] = await db.select().from(organizations).where(eq(organizations.id, tenantId));
    if (!row) throw Errors.notFound('Organization');
    return toOrganization(row);
  }

  async update(
    db: Db,
    tenantId: string,
    input: UpdateOrganizationInput,
    expectedVersion: number,
  ): Promise<Organization> {
    this.access.assertOrganization('organization:edit');
    const before = await this.get(db, tenantId);
    const actorId = RequestContextStore.get()?.actor?.id ?? null;
    const [row] = await db
      .update(organizations)
      .set({
        ...(input.legalName !== undefined && { legalName: input.legalName }),
        ...(input.displayName !== undefined && { displayName: input.displayName }),
        ...(input.contactEmail !== undefined && { contactEmail: input.contactEmail }),
        ...(input.contactPhone !== undefined && { contactPhone: input.contactPhone }),
        ...(input.website !== undefined && { website: input.website }),
        ...(input.address !== undefined && addressToColumns(input.address)),
        version: sql`${organizations.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId,
      })
      .where(and(eq(organizations.id, tenantId), eq(organizations.version, expectedVersion)))
      .returning();
    if (!row) throw Errors.versionMismatch();
    const after = toOrganization(row);
    await this.audit.record(db, {
      tenantId,
      action: 'organization.updated',
      resourceType: 'organization',
      resourceId: tenantId,
      changes: diffChanges(before, after, [
        'legalName',
        'displayName',
        'contactEmail',
        'contactPhone',
        'website',
        'address',
      ]),
    });
    await this.outbox.add(db, {
      tenantId,
      type: 'organization.updated',
      aggregateType: 'organization',
      aggregateId: tenantId,
      payload: { organizationId: tenantId },
    });
    return after;
  }
}
