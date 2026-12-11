/**
 * Permission catalogue: the single source of permission keys (ROLE_PERMISSION_MATRIX.md §10).
 * Keys are `resource:action`. Tenants cannot invent permissions; role templates arrive in Phase 04.
 */
export const PERMISSIONS = {
  'platform.tenant:view': 'View tenants on the platform',
  'platform.tenant:create': 'Register new tenants',
  'platform.tenant:edit': 'Edit tenant details',
  'platform.tenant:status': 'Suspend, reactivate or deactivate tenants',
  'organization:view': 'View the organization profile',
  'organization:edit': 'Edit the organization profile',
  'hospital:view': 'View hospitals',
  'hospital:create': 'Create hospitals',
  'hospital:edit': 'Edit, activate and deactivate hospitals',
  'branch:view': 'View branches',
  'branch:create': 'Create branches',
  'branch:edit': 'Edit, activate and deactivate branches',
  'settings:view': 'View settings',
  'settings:edit': 'Change settings',
} as const;

export type Permission = keyof typeof PERMISSIONS;

export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

export const isPermission = (value: string): value is Permission => value in PERMISSIONS;
