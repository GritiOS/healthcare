import { eq } from 'drizzle-orm';
import type { Db } from '../../../platform/database';
import { organizations } from '../infrastructure/schema';

/**
 * Serializes structural changes (create/activate/deactivate of hospitals and branches) per tenant so limit and
 * last-active checks are race-free (BR-07, BR-09).
 */
export async function lockTenantStructure(db: Db, tenantId: string): Promise<void> {
  await db
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.id, tenantId))
    .for('update');
}
