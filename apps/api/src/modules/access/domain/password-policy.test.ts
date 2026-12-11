import { describe, expect, it } from 'vitest';
import { assertPasswordAllowed } from './password-policy';

describe('password policy (AR-02)', () => {
  it('accepts a long passphrase', () => {
    expect(() => assertPasswordAllowed('correct horse battery staple', 'ravi@example.com')).not.toThrow();
  });
  it.each([
    ['short1', 'too short'],
    ['password1234', 'common'],
    ['aaaaaaaaaaaaaa', 'repeated'],
    ['123456789012', 'sequence'],
    ['ravikumar-2026!', 'contains email name'],
  ])('rejects %s (%s)', (pw) => {
    expect(() => assertPasswordAllowed(pw, 'ravikumar@example.com')).toThrow();
  });
});
