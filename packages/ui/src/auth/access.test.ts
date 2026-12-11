import { describe, expect, it } from 'vitest';
import { Access } from './access';

const me = (
  permissions: Record<string, { type: 'organization' | 'hospital' | 'branch' | 'department'; id: string }[]>,
) =>
  new Access({
    user: { id: 'u', email: 'e', name: 'n', phone: null, mfaEnabled: false },
    workplace: null,
    permissions,
    readOnly: false,
  });

describe('frontend access checks', () => {
  it('organization scope covers everything', () => {
    const a = me({ 'branch:edit': [{ type: 'organization', id: 'O' }] });
    expect(a.can('branch:edit', { organizationId: 'O', hospitalId: 'H', branchId: 'B' })).toBe(true);
    expect(a.organizationWide('branch:edit')).toBe(true);
  });
  it('branch scope covers only that branch', () => {
    const a = me({ 'branch:edit': [{ type: 'branch', id: 'B1' }] });
    expect(a.can('branch:edit', { organizationId: 'O', hospitalId: 'H', branchId: 'B1' })).toBe(true);
    expect(a.can('branch:edit', { organizationId: 'O', hospitalId: 'H', branchId: 'B2' })).toBe(false);
    expect(a.has('branch:edit')).toBe(true);
    expect(a.has('hospital:edit')).toBe(false);
  });
});
