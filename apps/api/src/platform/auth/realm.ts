import { SetMetadata } from '@nestjs/common';

export const API_REALM = 'hms:apiRealm';
export type ApiRealm = 'platform' | 'tenant' | 'identity';

/** Platform API controller: requires a platform workplace (Super Admin console). */
export const PlatformApi = () => SetMetadata(API_REALM, 'platform' satisfies ApiRealm);
/** Tenant API controller: runs in the tenant of the access token. */
export const TenantApi = () => SetMetadata(API_REALM, 'tenant' satisfies ApiRealm);
/** Own-account API: any authenticated session, with or without a selected workplace; no permission needed. */
export const IdentityApi = () => SetMetadata(API_REALM, 'identity' satisfies ApiRealm);
