import { SetMetadata } from '@nestjs/common';

export const API_REALM = 'hms:apiRealm';
export type ApiRealm = 'platform' | 'tenant';

/** Platform API controller: callable only by platform users (Super Admin console). */
export const PlatformApi = () => SetMetadata(API_REALM, 'platform' satisfies ApiRealm);
/** Tenant API controller: runs in the tenant resolved from authentication. */
export const TenantApi = () => SetMetadata(API_REALM, 'tenant' satisfies ApiRealm);
