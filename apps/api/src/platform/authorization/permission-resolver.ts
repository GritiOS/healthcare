import type { AccessSnapshot } from '../context/access-snapshot';
import type { RequestContext } from '../context/request-context';

/** Builds the access snapshot for a request. Implemented by the access module (catalog module C). */
export interface PermissionResolver {
  load(ctx: RequestContext): Promise<AccessSnapshot>;
}

export const PERMISSION_RESOLVER = Symbol('PERMISSION_RESOLVER');
