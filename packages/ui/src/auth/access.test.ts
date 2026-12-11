import { describe, expect, it } from 'vitest';
import { Access } from './access';

const me = (
  permissions: Record<string, { type: 'organization' | 'hospital' | 'branch' | 'department'; id: string }[]>,
  subscriptionStatus: string | null = null,
) =>
  new Access({
    user: { id: 'u', email: 'e', name: 'n', phone: null, mfaEnabled: false },
    workplace: null,
    permissions,
    readOnly: false,
    subscriptionStatus,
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
  it('a read-only subscription hides changes except subscription management', () => {
    const org = [{ type: 'organization' as const, id: 'O' }];
    const perms = { 'hospital:view': org, 'hospital:create': org, 'subscription:manage': org };
    const a = me(perms, 'expired');
    expect(a.subscriptionReadOnly).toBe(true);
    expect(a.has('hospital:view')).toBe(true);
    expect(a.can('hospital:create', { organizationId: 'O' })).toBe(false);
    expect(a.organizationWide('subscription:manage')).toBe(true);
    expect(me(perms, 'past_due').has('hospital:create')).toBe(true);
  });
});
