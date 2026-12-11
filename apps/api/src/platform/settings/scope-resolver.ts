import type { SettingScopeType } from '@hms/contracts';
import type { Db } from '../database/database.service';

/** Ancestry of a configuration scope inside the tenant. */
export interface ScopeChain {
  organizationId: string;
  hospitalId?: string;
  branchId?: string;
}

/**
 * Implemented by the organization module (dependency inversion: platform core must not import modules).
 * Returns null when the scope does not exist in the current tenant.
 */
export interface ScopeResolver {
  resolve(db: Db, tenantId: string, scopeType: SettingScopeType, scopeId: string): Promise<ScopeChain | null>;
}

export const SCOPE_RESOLVER = Symbol('SCOPE_RESOLVER');
