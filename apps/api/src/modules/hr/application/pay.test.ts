import { describe, expect, it } from 'vitest';
import type { PayComponentRow } from '../infrastructure/schema';
import { structureAmounts } from './payroll.service';
import { shiftMinutes } from './rosters.service';

const component = (
  id: string,
  calc: 'fixed' | 'percent',
  extra: Partial<PayComponentRow> = {},
): PayComponentRow =>
  ({
    id,
    code: id.toUpperCase(),
    name: id,
    kind: 'earning',
    calc,
    percentOf: [],
    prorated: true,
    isActive: true,
    sortOrder: 0,
    ...extra,
  }) as PayComponentRow;

const components = new Map(
  [
    component('basic', 'fixed'),
    component('da', 'fixed', { prorated: false }),
    component('hra', 'percent', { percentOf: ['basic'] }),
    component('pf', 'percent', { kind: 'deduction', percentOf: ['basic', 'da'] }),
    component('welfare', 'fixed', { kind: 'deduction', prorated: false }),
  ].map((c) => [c.id, c]),
);
const fixed = (componentId: string, amountMinor: number) => ({ componentId, amountMinor, rateBp: null });
const rate = (componentId: string, rateBp: number) => ({ componentId, amountMinor: null, rateBp });

describe('pay structure amounts (R15-65, P15-1)', () => {
  const lines = [
    fixed('basic', 3_000_000),
    fixed('da', 500_000),
    rate('hra', 4000),
    rate('pf', 1200),
    fixed('welfare', 20_000),
  ];

  it('works out a full month: fixed amounts and percentages of fixed components', () => {
    const a = structureAmounts(lines, components, 1);
    expect(Object.fromEntries(a)).toEqual({
      basic: 3_000_000,
      da: 500_000,
      hra: 1_200_000,
      pf: 420_000,
      welfare: 20_000,
    });
  });

  it('reduces prorated components for loss of pay; percentages follow their base', () => {
    // 28.5 paid days of 30.
    const a = structureAmounts(lines, components, 28.5 / 30);
    expect(a.get('basic')).toBe(2_850_000);
    expect(a.get('da')).toBe(500_000);
    expect(a.get('hra')).toBe(1_140_000);
    expect(a.get('pf')).toBe(402_000);
    expect(a.get('welfare')).toBe(20_000);
  });

  it('rounds to the paisa and takes a percentage of components the employee lacks as nothing', () => {
    const a = structureAmounts(
      [fixed('basic', 1_000_001), rate('hra', 3333), rate('pf', 1200)],
      components,
      0.5,
    );
    expect(a.get('basic')).toBe(500_001);
    expect(a.get('hra')).toBe(166_650);
    expect(a.get('pf')).toBe(60_000);
    expect(structureAmounts([rate('hra', 4000)], components, 1).get('hra')).toBe(0);
  });

  it('ignores lines of unknown components and values that do not match the calculation', () => {
    const a = structureAmounts(
      [fixed('gone', 100), rate('basic', 500), { componentId: 'hra', amountMinor: 100, rateBp: null }],
      components,
      1,
    );
    expect(a.size).toBe(0);
  });
});

describe('shift length (R15-62)', () => {
  it('counts minutes, a shift ending at or before its start ending the next day', () => {
    expect(shiftMinutes({ startsAt: '09:00:00', endsAt: '17:00:00' })).toBe(480);
    expect(shiftMinutes({ startsAt: '22:00', endsAt: '06:00' })).toBe(480);
    expect(shiftMinutes({ startsAt: '20:00', endsAt: '08:00' })).toBe(720);
    expect(shiftMinutes({ startsAt: '07:30', endsAt: '13:45' })).toBe(375);
  });
});
