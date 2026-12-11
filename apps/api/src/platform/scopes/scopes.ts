import type { Db } from '../database/database.service';

import type { ScopeChain as SharedChain, ScopeType as SharedType } from '@hms/permissions';

export type ScopeType = SharedType;
export type ScopeChain = SharedChain;

/** An assignment scope with its resolved ancestry (always present on the server). */
export interface ScopeRef {
  type: ScopeType;
  id: string;
  chain: ScopeChain;
}

export interface CoveredIds {
  hospitalIds: Set<string>;
  branchIds: Set<string>;
  departmentIds: Set<string>;
}

/**
 * Implemented by the organization module (dependency inversion: platform core never imports domain modules).
 */
export interface ScopeResolver {
  /** Returns null when the scope does not exist in the current tenant. */
  resolve(db: Db, tenantId: string, scopeType: ScopeType, scopeId: string): Promise<ScopeChain | null>;
  /** All hospitals, branches and departments at or below the given scopes. */
  expand(db: Db, refs: ScopeRef[]): Promise<CoveredIds>;
  /** Display name of a scope. */
  names(db: Db, refs: { type: ScopeType; id: string }[]): Promise<Map<string, string>>;
  /** Business codes of a branch and its hospital (document numbering). */
  codes(db: Db, branchId: string): Promise<{ hospitalCode: string; branchCode: string } | null>;
}

export const SCOPE_RESOLVER = Symbol('SCOPE_RESOLVER');

export { covers, levelId, targetType } from '@hms/permissions';
