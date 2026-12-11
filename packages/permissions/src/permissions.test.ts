import { describe, expect, it } from 'vitest';
import { ALL_PERMISSIONS, isPermission, PERMISSIONS } from './index';

describe('permission catalogue', () => {
  it('keys follow resource:action with a description', () => {
    for (const key of ALL_PERMISSIONS) {
      expect(key).toMatch(/^[a-z][a-z.]*:[a-z]+$/);
      expect(PERMISSIONS[key].length).toBeGreaterThan(5);
    }
  });
  it('recognizes only catalogue keys', () => {
    expect(isPermission('hospital:view')).toBe(true);
    expect(isPermission('hospital:delete')).toBe(false);
  });
});
