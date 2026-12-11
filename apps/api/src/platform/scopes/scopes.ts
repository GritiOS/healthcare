import type { Db } from '../database/database.service';

export type ScopeType = 'organization' | 'hospital' | 'branch' | 'department';

/** Ancestry of a scope inside the tenant. */
export interface ScopeChain {
  organizationId: string;
  hospitalId?: string;
  branchId?: string;
  departmentId?: string;
}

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
}

export const SCOPE_RESOLVER = Symbol('SCOPE_RESOLVER');

export const levelId = (chain: ScopeChain, type: ScopeType): string | undefined =>
  type === 'organization'
    ? chain.organizationId
    : type === 'hospital'
      ? chain.hospitalId
      : type === 'branch'
        ? chain.branchId
        : chain.departmentId;

const DEPTH: Record<ScopeType, number> = { organization: 0, hospital: 1, branch: 2, department: 3 };

export const targetType = (chain: ScopeChain): ScopeType =>
  chain.departmentId
    ? 'department'
    : chain.branchId
      ? 'branch'
      : chain.hospitalId
        ? 'hospital'
        : 'organization';

/**
 * Whether an assignment at `ref` covers `target` (ROLE_PERMISSION_MATRIX.md §1):
 * - downwards: the target lies inside the assigned scope;
 * - upwards, for view permissions only: the target is an ancestor of the assigned scope (read context).
 */
export function covers(ref: ScopeRef, target: ScopeChain, viewPermission: boolean): boolean {
  if (ref.type === 'organization') return true;
  if (levelId(target, ref.type) === ref.id) return true;
  if (!viewPermission) return false;
  const t = targetType(target);
  return DEPTH[t] < DEPTH[ref.type] && levelId(ref.chain, t) === levelId(target, t);
}
