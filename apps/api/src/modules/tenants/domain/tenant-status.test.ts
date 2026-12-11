import { describe, expect, it } from 'vitest';
import { AppError } from '../../../platform/http';
import { nextTenantStatus } from './tenant-status';

describe('tenant status machine (BR-03)', () => {
  it('allows the defined transitions', () => {
    expect(nextTenantStatus('active', 'suspend')).toBe('suspended');
    expect(nextTenantStatus('suspended', 'reactivate')).toBe('active');
    expect(nextTenantStatus('deactivated', 'reactivate')).toBe('active');
    expect(nextTenantStatus('active', 'deactivate')).toBe('deactivated');
    expect(nextTenantStatus('suspended', 'deactivate')).toBe('deactivated');
  });
  it.each([
    ['active', 'reactivate'],
    ['suspended', 'suspend'],
    ['deactivated', 'suspend'],
    ['deactivated', 'deactivate'],
  ] as const)('refuses %s → %s', (from, action) => {
    expect(() => nextTenantStatus(from, action)).toThrow(AppError);
  });
});
