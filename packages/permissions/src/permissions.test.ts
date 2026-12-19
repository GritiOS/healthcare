import { describe, expect, it } from 'vitest';
import {
  ALL_PERMISSIONS,
  isPermission,
  PERMISSIONS,
  PLATFORM_ROLES,
  ROLE_TEMPLATES,
  SUPPORT_ACCESS_PERMISSIONS,
  TENANT_PERMISSIONS,
} from './index';

describe('permission catalogue', () => {
  it('keys follow resource:action with a description', () => {
    for (const key of ALL_PERMISSIONS) {
      expect(key).toMatch(/^[a-z][a-z_.]*:[a-z_]+$/);
      expect(PERMISSIONS[key].length).toBeGreaterThan(5);
    }
  });
  it('recognizes only catalogue keys', () => {
    expect(isPermission('hospital:view')).toBe(true);
    expect(isPermission('hospital:delete')).toBe(false);
  });
});

describe('role templates', () => {
  it('reference only tenant permissions', () => {
    for (const [key, t] of Object.entries(ROLE_TEMPLATES)) {
      for (const p of t.permissions) expect(p in TENANT_PERMISSIONS, `${key}: ${p}`).toBe(true);
    }
  });
  it('platform roles reference only platform permissions', () => {
    for (const role of Object.values(PLATFORM_ROLES))
      for (const p of role.permissions) expect(p.startsWith('platform.')).toBe(true);
  });
  it('support access is read-only', () => {
    expect(SUPPORT_ACCESS_PERMISSIONS.length).toBeGreaterThan(0);
    expect(SUPPORT_ACCESS_PERMISSIONS.every((p) => p.endsWith(':view'))).toBe(true);
    expect(SUPPORT_ACCESS_PERMISSIONS).not.toContain('payroll:view');
  });
  it('includes the roles of the Phase 04 list, Hospital Owner and the Phase 12 to 16 roles', () => {
    expect(Object.keys(ROLE_TEMPLATES).sort()).toEqual(
      [
        'accountant',
        'billing_executive',
        'biomedical_engineer',
        'branch_admin',
        'department_head',
        'doctor',
        'hospital_admin',
        'hospital_owner',
        'housekeeping_supervisor',
        'hr_manager',
        'insurance_executive',
        'inventory_manager',
        'lab_technician',
        'medical_records_officer',
        'nurse',
        'nursing_supervisor',
        'ot_coordinator',
        'pathologist',
        'privacy_officer',
        'pharmacist',
        'purchase_officer',
        'radiologist',
        'radiology_technician',
        'receptionist',
        'store_keeper',
      ].sort(),
    );
  });
});
