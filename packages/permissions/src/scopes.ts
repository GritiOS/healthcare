/** Scope model shared by the API and the web apps (ROLE_PERMISSION_MATRIX.md §1). */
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
  /** Ancestry of the assigned scope; needed for the upward (view) rule, optional for downward checks. */
  chain?: ScopeChain;
}

const DEPTH: Record<ScopeType, number> = { organization: 0, hospital: 1, branch: 2, department: 3 };

export const levelId = (chain: ScopeChain, type: ScopeType): string | undefined =>
  type === 'organization'
    ? chain.organizationId
    : type === 'hospital'
      ? chain.hospitalId
      : type === 'branch'
        ? chain.branchId
        : chain.departmentId;

export const targetType = (chain: ScopeChain): ScopeType =>
  chain.departmentId
    ? 'department'
    : chain.branchId
      ? 'branch'
      : chain.hospitalId
        ? 'hospital'
        : 'organization';

/**
 * Whether an assignment at `ref` covers `target`:
 * - downwards: the target lies inside the assigned scope;
 * - upwards, for view permissions only: the target is an ancestor of the assigned scope (read context).
 */
export function covers(ref: ScopeRef, target: ScopeChain, viewPermission: boolean): boolean {
  if (ref.type === 'organization') return true;
  if (levelId(target, ref.type) === ref.id) return true;
  if (!viewPermission || !ref.chain) return false;
  const t = targetType(target);
  return DEPTH[t] < DEPTH[ref.type] && levelId(ref.chain, t) === levelId(target, t);
}
