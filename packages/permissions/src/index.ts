export * from './scopes';
import type { ScopeType } from './scopes';

/**
 * Permission catalogue: the single source of permission keys (ROLE_PERMISSION_MATRIX.md §10).
 * Keys are `resource:action`. Tenants cannot invent permissions; they combine them into roles.
 */
export const TENANT_PERMISSIONS = {
  'organization:view': 'View the organization profile',
  'organization:edit': 'Edit the organization profile',
  'hospital:view': 'View hospitals',
  'hospital:create': 'Create hospitals',
  'hospital:edit': 'Edit, activate and deactivate hospitals',
  'branch:view': 'View branches',
  'branch:create': 'Create branches',
  'branch:edit': 'Edit, activate and deactivate branches',
  'department:view': 'View departments',
  'department:create': 'Create departments',
  'department:edit': 'Edit, activate and deactivate departments',
  'settings:view': 'View settings',
  'settings:edit': 'Change settings',
  'user:view': 'View staff users',
  'user:create': 'Invite staff users',
  'user:edit': 'Edit staff users, suspend them and assign roles',
  'role:view': 'View roles',
  'role:create': 'Create custom roles',
  'role:edit': 'Edit custom roles',
  'role:delete': 'Delete unused custom roles',
  'audit:view': 'View the audit log',
  'support_access:approve': 'Approve or revoke platform support access',
  'subscription:view': 'View the subscription, usage and invoices',
  'subscription:manage': 'Change plan, buy add-ons or cancel the subscription',
  'master:view': 'View master data (services, tariffs, medicines, templates, schedules)',
  'master:edit': 'Create, edit and deactivate organization master data',
  'tariff:edit': 'Set service tariffs for the organization, a hospital or a branch',
  'schedule:edit': 'Set working hours, holidays and doctor availability',
  'clinical_template:edit': 'Create and publish clinical templates',
  'patient:view': 'Search and view patients (opening a record is logged)',
  'patient:create': 'Register patients at a branch',
  'patient:edit': 'Edit patient demographics, identifiers, contacts and coverage; record consent',
  'patient_summary:edit': 'Record allergies, current medications and histories',
  'patient_document:create': 'Upload patient documents and mark them entered in error',
  'patient:merge': 'Merge duplicate patients and undo merges',
  'privacy_notice:edit': 'Write and publish the privacy notice',
  'appointment:view': 'View the appointment calendar, queue and waitlist',
  'appointment:book': 'Book, confirm, reschedule, cancel and check in appointments; manage the waitlist',
  'queue:manage': 'Issue walk-in tokens and call, complete or release patients in the queue',
  'notification:view': 'View the message delivery log',
  'encounter:view': 'View visits, the doctor worklist and the queue display board',
  'encounter:manage':
    'Create visits at the desk, cancel them, reassign the doctor or mark them entered in error',
  'consultation:conduct': 'Start, hold, resume, refer and complete own consultations',
  'bill:view': 'View charges, bills, payments and receipts',
  'charge:create': 'Add charges to a visit and cancel unbilled charges',
  'bill:create': 'Issue bills from unbilled charges',
  'payment:collect': 'Record payments and issue receipts',
  'bill:cancel': 'Cancel unpaid bills and void payments',
  'clinical_document:view': 'Read vitals and clinical documents (opening them is logged)',
  'vitals:record': 'Record vitals and correct own entries by amendment',
  'clinical_document:write': 'Write, sign, discard and amend own clinical notes; add addenda',
  'clinical_document:void': 'Mark signed clinical documents entered in error',
  'prescription:view': 'Read, print and email signed prescriptions',
  'order:view': 'See investigation and procedure orders',
  'order:create': 'Place and cancel investigation and procedure orders',
  'investigation_definition:edit': 'Create and publish lab and radiology definitions; manage modalities',
  'specimen:collect': 'Collect samples and print labels',
  'lab:process': 'Receive and reject specimens, send tests out, enter results and start corrections',
  'lab_result:verify': 'Verify and release lab results',
  'radiology:schedule': 'Schedule radiology orders on modalities',
  'radiology:perform': 'Start radiology exams and attach images',
  'radiology_report:write': 'Write, finalize and correct radiology reports',
  'result:view': 'Read, print and email released lab and radiology results',
} as const;

export const PLATFORM_PERMISSIONS = {
  'platform.tenant:view': 'View tenants on the platform',
  'platform.tenant:create': 'Register new tenants',
  'platform.tenant:edit': 'Edit tenant details',
  'platform.tenant:status': 'Suspend, reactivate or deactivate tenants',
  'platform.user:view': 'View platform staff',
  'platform.user:create': 'Invite platform staff',
  'platform.user:edit': 'Change platform staff roles and status',
  'platform.audit:view': 'View the platform audit log',
  'platform.support:request': 'Request support access to a tenant',
  'platform.plan:view': 'View plans, add-ons and prices',
  'platform.plan:edit': 'Create and publish plans, add-ons and prices',
  'platform.subscription:view': 'View tenant subscriptions and invoices',
  'platform.subscription:edit': 'Change tenant subscriptions, trials and overrides',
  'platform.payment:record': 'Record payments and void invoices',
  'platform.settings:edit': 'Edit platform billing settings',
  'platform.terminology:edit': 'Import and publish terminology code systems (ICD-10, drug reference)',
} as const;

export const PERMISSIONS = { ...TENANT_PERMISSIONS, ...PLATFORM_PERMISSIONS } as const;

export type TenantPermission = keyof typeof TENANT_PERMISSIONS;
export type PlatformPermission = keyof typeof PLATFORM_PERMISSIONS;
export type Permission = keyof typeof PERMISSIONS;

export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];
export const ALL_TENANT_PERMISSIONS = Object.keys(TENANT_PERMISSIONS) as TenantPermission[];

export const isPermission = (value: string): value is Permission => value in PERMISSIONS;
export const isTenantPermission = (value: string): value is TenantPermission => value in TENANT_PERMISSIONS;

/** Read-only subset granted during approved platform support access (AR-10). */
export const SUPPORT_ACCESS_PERMISSIONS = ALL_TENANT_PERMISSIONS.filter((p) => p.endsWith(':view'));

export interface RoleTemplate {
  name: string;
  description: string;
  /** Scope at which the role is normally assigned (a hint for the user interface). */
  defaultScope: ScopeType;
  permissions: readonly TenantPermission[];
}

const BASE_VIEW: TenantPermission[] = [
  'organization:view',
  'hospital:view',
  'branch:view',
  'department:view',
  'settings:view',
  'master:view',
];

/**
 * System role templates (ROLE_PERMISSION_MATRIX.md §3). Copied into every tenant as non-editable system roles and
 * re-synchronized when the product changes them. Later phases add their permissions here.
 */
export const ROLE_TEMPLATES = {
  hospital_owner: {
    name: 'Hospital Owner',
    description: 'Owns the organization account. Full administrative access.',
    defaultScope: 'organization',
    permissions: ALL_TENANT_PERMISSIONS,
  },
  hospital_admin: {
    name: 'Hospital Admin',
    description: 'Administers the organization or a hospital. Views but does not change the subscription.',
    defaultScope: 'organization',
    permissions: ALL_TENANT_PERMISSIONS.filter((p) => p !== 'subscription:manage'),
  },
  branch_admin: {
    name: 'Branch Admin',
    description: 'Administers one branch: departments, settings and staff.',
    defaultScope: 'branch',
    permissions: [
      ...BASE_VIEW,
      'branch:edit',
      'department:create',
      'department:edit',
      'settings:edit',
      'user:view',
      'user:create',
      'user:edit',
      'role:view',
      'audit:view',
      'tariff:edit',
      'schedule:edit',
      'patient:view',
      'patient:create',
      'patient:edit',
      'patient_document:create',
      'patient:merge',
      'appointment:view',
      'appointment:book',
      'queue:manage',
      'notification:view',
      'encounter:view',
      'encounter:manage',
      'bill:view',
      'charge:create',
      'bill:create',
      'payment:collect',
      'bill:cancel',
      'order:view',
      'order:create',
      'result:view',
      'radiology:schedule',
    ],
  },
  department_head: {
    name: 'Department Head',
    description: 'Leads a department.',
    defaultScope: 'department',
    permissions: [
      ...BASE_VIEW,
      'department:edit',
      'user:view',
      'role:view',
      'clinical_template:edit',
      'patient:view',
      'appointment:view',
      'encounter:view',
      'clinical_document:view',
      'clinical_document:void',
      'order:view',
      'prescription:view',
      'investigation_definition:edit',
      'result:view',
    ],
  },
  receptionist: {
    name: 'Receptionist',
    description: 'Front desk.',
    defaultScope: 'branch',
    permissions: [
      ...BASE_VIEW,
      'patient:view',
      'patient:create',
      'patient:edit',
      'patient_document:create',
      'appointment:view',
      'appointment:book',
      'queue:manage',
      'encounter:view',
      'encounter:manage',
      'bill:view',
      'charge:create',
      'bill:create',
      'payment:collect',
      'order:view',
      'order:create',
      'radiology:schedule',
      'result:view',
    ],
  },
  doctor: {
    name: 'Doctor',
    description: 'Clinician who prescribes.',
    defaultScope: 'branch',
    permissions: [
      ...BASE_VIEW,
      'patient:view',
      'patient:create',
      'patient:edit',
      'patient_summary:edit',
      'patient_document:create',
      'appointment:view',
      'appointment:book',
      'queue:manage',
      'encounter:view',
      'consultation:conduct',
      'clinical_document:view',
      'vitals:record',
      'clinical_document:write',
      'order:view',
      'prescription:view',
      'order:create',
      'result:view',
    ],
  },
  nurse: {
    name: 'Nurse',
    description: 'Nursing staff.',
    defaultScope: 'department',
    permissions: [
      ...BASE_VIEW,
      'patient:view',
      'patient:edit',
      'patient_summary:edit',
      'patient_document:create',
      'appointment:view',
      'queue:manage',
      'encounter:view',
      'clinical_document:view',
      'vitals:record',
      'order:view',
      'prescription:view',
      'specimen:collect',
      'result:view',
    ],
  },
  lab_technician: {
    name: 'Lab Technician',
    description: 'Laboratory staff.',
    defaultScope: 'branch',
    permissions: [
      ...BASE_VIEW,
      'patient:view',
      'patient_document:create',
      'encounter:view',
      'order:view',
      'specimen:collect',
      'lab:process',
      'result:view',
    ],
  },
  pathologist: {
    name: 'Pathologist',
    description: 'Laboratory head: verifies and releases lab results.',
    defaultScope: 'branch',
    permissions: [
      ...BASE_VIEW,
      'patient:view',
      'patient_document:create',
      'encounter:view',
      'order:view',
      'investigation_definition:edit',
      'specimen:collect',
      'lab:process',
      'lab_result:verify',
      'result:view',
    ],
  },
  radiologist: {
    name: 'Radiologist',
    description: 'Radiology reporting.',
    defaultScope: 'branch',
    permissions: [
      ...BASE_VIEW,
      'patient:view',
      'patient_document:create',
      'encounter:view',
      'order:view',
      'investigation_definition:edit',
      'radiology:schedule',
      'radiology:perform',
      'radiology_report:write',
      'result:view',
    ],
  },
  radiology_technician: {
    name: 'Radiology Technician',
    description: 'Performs radiology exams.',
    defaultScope: 'branch',
    permissions: [
      ...BASE_VIEW,
      'patient:view',
      'patient_document:create',
      'encounter:view',
      'order:view',
      'radiology:schedule',
      'radiology:perform',
      'result:view',
    ],
  },
  pharmacist: {
    name: 'Pharmacist',
    description: 'Pharmacy staff.',
    defaultScope: 'branch',
    permissions: [...BASE_VIEW, 'patient:view', 'encounter:view', 'prescription:view'],
  },
  billing_executive: {
    name: 'Billing Executive',
    description: 'Billing counter.',
    defaultScope: 'branch',
    permissions: [
      ...BASE_VIEW,
      'patient:view',
      'appointment:view',
      'encounter:view',
      'bill:view',
      'charge:create',
      'bill:create',
      'payment:collect',
      'bill:cancel',
      'order:view',
    ],
  },
  accountant: {
    name: 'Accountant',
    description: 'Finance and accounts.',
    defaultScope: 'hospital',
    permissions: [...BASE_VIEW, 'subscription:view', 'bill:view'],
  },
  inventory_manager: {
    name: 'Inventory Manager',
    description: 'Stores and purchase.',
    defaultScope: 'hospital',
    permissions: BASE_VIEW,
  },
  hr_manager: {
    name: 'HR Manager',
    description: 'Staff administration.',
    defaultScope: 'organization',
    permissions: [...BASE_VIEW, 'user:view', 'user:create', 'user:edit', 'role:view'],
  },
} as const satisfies Record<string, RoleTemplate>;

export type RoleTemplateKey = keyof typeof ROLE_TEMPLATES;
export const OWNER_ROLE_KEY: RoleTemplateKey = 'hospital_owner';

export type PlatformRole = 'super_admin' | 'support_admin';

export const PLATFORM_ROLES: Record<
  PlatformRole,
  { name: string; permissions: readonly PlatformPermission[] }
> = {
  super_admin: {
    name: 'Super Admin',
    permissions: Object.keys(PLATFORM_PERMISSIONS) as PlatformPermission[],
  },
  support_admin: {
    name: 'SaaS Support Admin',
    permissions: [
      'platform.tenant:view',
      'platform.support:request',
      'platform.plan:view',
      'platform.subscription:view',
    ],
  },
};
