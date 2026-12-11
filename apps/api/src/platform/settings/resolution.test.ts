import { SETTING_DEFINITIONS } from '@hms/contracts';
import { describe, expect, it } from 'vitest';
import { OverrideRow, resolveEffective } from './resolution';

const chain = { organizationId: 'org', hospitalId: 'hos', branchId: 'br' };
const tz = (rows: OverrideRow[], requested = { scopeType: 'branch' as const, scopeId: 'br' }) =>
  resolveEffective(SETTING_DEFINITIONS, rows, chain, requested).find((s) => s.key === 'general.timeZone')!;

describe('resolveEffective', () => {
  it('falls back to the registry default', () => {
    expect(tz([])).toMatchObject({ value: 'Asia/Kolkata', source: 'default', overrideVersion: null });
  });
  it('most specific override wins', () => {
    const rows: OverrideRow[] = [
      { key: 'general.timeZone', scopeType: 'organization', scopeId: 'org', value: 'Asia/Dubai', version: 1 },
      { key: 'general.timeZone', scopeType: 'hospital', scopeId: 'hos', value: 'Asia/Kathmandu', version: 2 },
    ];
    expect(tz(rows)).toMatchObject({ value: 'Asia/Kathmandu', source: 'hospital', overrideVersion: null });
    rows.push({
      key: 'general.timeZone',
      scopeType: 'branch',
      scopeId: 'br',
      value: 'Asia/Dhaka',
      version: 5,
    });
    expect(tz(rows)).toMatchObject({ value: 'Asia/Dhaka', source: 'branch', overrideVersion: 5 });
  });
  it('ignores overrides at scopes the key does not allow', () => {
    const rows: OverrideRow[] = [
      { key: 'general.currency', scopeType: 'branch', scopeId: 'br', value: 'USD', version: 1 },
    ];
    const cur = resolveEffective(SETTING_DEFINITIONS, rows, chain, {
      scopeType: 'branch',
      scopeId: 'br',
    }).find((s) => s.key === 'general.currency');
    expect(cur).toMatchObject({ value: 'INR', source: 'default' });
  });
});
