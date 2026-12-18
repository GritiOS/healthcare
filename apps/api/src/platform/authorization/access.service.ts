import { Inject, Injectable } from '@nestjs/common';
import { RequestContextStore } from '../context/request-context';
import type { Db } from '../database/database.service';
import { Errors } from '../http/app-error';
import { CoveredIds, SCOPE_RESOLVER, ScopeChain, ScopeResolver, ScopeType } from '../scopes/scopes';

export type ListFilter = { all: true } | ({ all: false } & CoveredIds);

/** Target-level authorization for services (the guard only checks that a permission is held somewhere). */
@Injectable()
export class AccessService {
  constructor(@Inject(SCOPE_RESOLVER) private readonly scopes: ScopeResolver) {}

  covers(permission: string, target: ScopeChain): boolean {
    return RequestContextStore.requireAccess().covers(permission, target);
  }

  /** Like `covers`, but a view permission held below the target does not reach up to it. */
  coversWithin(permission: string, target: ScopeChain): boolean {
    return RequestContextStore.requireAccess().coversWithin(permission, target);
  }

  /** Throws 404 (not 403) so records outside the caller's scope are not revealed. */
  assert(permission: string, target: ScopeChain, what = 'Resource'): void {
    const access = RequestContextStore.requireAccess();
    if (access.covers(permission, target)) return;
    const viewTarget = permission.replace(/:[a-z_]+$/, ':view');
    throw access.covers(viewTarget, target) ? Errors.permissionDenied() : Errors.notFound(what);
  }

  assertOrganization(permission: string): void {
    const tenantId = RequestContextStore.requireTenantId();
    if (!this.covers(permission, { organizationId: tenantId })) throw Errors.permissionDenied();
  }

  async chain(db: Db, type: ScopeType, id: string): Promise<ScopeChain | null> {
    return this.scopes.resolve(db, RequestContextStore.requireTenantId(), type, id);
  }

  /**
   * Records visible for a permission: everything for organization-wide holders, otherwise the covered hospitals,
   * branches and departments plus — for view permissions — the ancestors of the assigned scopes.
   */
  async listFilter(db: Db, permission: string): Promise<ListFilter> {
    const access = RequestContextStore.requireAccess();
    if (access.isOrganizationWide(permission)) return { all: true };
    const refs = [...access.refs(permission)];
    const ids = await this.scopes.expand(db, refs);
    if (permission.endsWith(':view')) {
      for (const r of refs) {
        if (r.chain.hospitalId) ids.hospitalIds.add(r.chain.hospitalId);
        if (r.chain.branchId) ids.branchIds.add(r.chain.branchId);
      }
    }
    return { all: false, ...ids };
  }
}
