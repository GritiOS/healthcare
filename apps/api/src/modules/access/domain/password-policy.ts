import { Errors } from '../../../platform/http';

/** Common long passwords; shorter ones are already rejected by the length rule. */
const COMMON = new Set([
  'password1234',
  'password12345',
  'password123456',
  'passwordpassword',
  'qwertyuiop12',
  'qwertyuiop123',
  'qwerty123456',
  '123456789012',
  '1234567890123',
  'abcdefghijkl',
  'iloveyou1234',
  'welcome12345',
  'adminadmin12',
  'administrator',
  'letmein12345',
  'changeme1234',
  'hospital1234',
  'hospital@123',
  'doctor123456',
  'india1234567',
]);

/** AR-02 password rules beyond length (NIST SP 800-63B style: no composition rules). */
export function assertPasswordAllowed(password: string, email: string): void {
  const lower = password.toLowerCase();
  const local = email.split('@')[0]?.toLowerCase() ?? '';
  const problems: string[] = [];
  if (password.length < 12 || password.length > 128) problems.push('Use 12 to 128 characters.');
  if (COMMON.has(lower)) problems.push('This password is too common.');
  if (/^(.)\1+$/.test(password)) problems.push('Do not repeat a single character.');
  if (/^(?:0123456789|1234567890|9876543210)+\d*$/.test(password))
    problems.push('Do not use a number sequence.');
  if (local.length >= 4 && lower.includes(local)) problems.push('Do not include your email name.');
  if (problems.length) {
    throw Errors.validation(
      problems.map((message) => ({ field: 'password', code: 'weak_password', message })),
    );
  }
}
