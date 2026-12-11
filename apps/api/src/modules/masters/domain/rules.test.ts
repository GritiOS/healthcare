import { describe, expect, it } from 'vitest';
import { availabilityViolations, overlappingSessions, pickTariff, TariffCandidate } from './rules';

const d = (s: string) => new Date(s);
const row = (
  scopeType: TariffCandidate['scopeType'],
  cat: string | null,
  from: string,
  to: string | null = null,
  id = '',
) => ({
  id: id || `${scopeType}-${cat}-${from}`,
  scopeType,
  patientCategoryId: cat,
  effectiveFrom: d(from),
  effectiveTo: to ? d(to) : null,
});

describe('MD-02 tariff resolution', () => {
  const rows = [
    row('organization', null, '2026-01-01'),
    row('hospital', null, '2026-01-01'),
    row('branch', null, '2026-06-01'),
    row('hospital', 'SENIOR', '2026-01-01'),
  ];
  it('prefers the most specific scope that is effective', () => {
    expect(pickTariff(rows, null, d('2026-07-01'))!.id).toBe('branch-null-2026-06-01');
    expect(pickTariff(rows, null, d('2026-03-01'))!.id).toBe('hospital-null-2026-01-01');
  });
  it('uses the category row at the same scope, never another category', () => {
    expect(pickTariff(rows, 'SENIOR', d('2026-03-01'))!.id).toBe('hospital-SENIOR-2026-01-01');
    expect(pickTariff(rows, 'STAFF', d('2026-03-01'))!.id).toBe('hospital-null-2026-01-01');
    // A general branch row beats a category row at the hospital (scope first).
    expect(pickTariff(rows, 'SENIOR', d('2026-07-01'))!.id).toBe('branch-null-2026-06-01');
  });
  it('respects end dates and returns null when nothing applies', () => {
    const closed = [
      row('organization', null, '2026-01-01', '2026-02-01'),
      row('organization', null, '2026-02-01'),
    ];
    expect(pickTariff(closed, null, d('2026-01-15'))!.id).toBe('organization-null-2026-01-01');
    expect(pickTariff(closed, null, d('2026-02-01'))!.id).toBe('organization-null-2026-02-01');
    expect(pickTariff(closed, null, d('2025-12-31'))).toBeNull();
  });
});

describe('MD-09 schedules', () => {
  const hours = new Map([
    [
      'B1',
      [
        { weekday: 1, opensAt: '09:00', closesAt: '13:00' },
        { weekday: 1, opensAt: '17:00', closesAt: '21:00' },
      ],
    ],
  ]);
  it('detects overlapping branch sessions', () => {
    expect(
      overlappingSessions([...hours.get('B1')!, { weekday: 1, opensAt: '12:00', closesAt: '14:00' }]),
    ).toEqual([2]);
    expect(overlappingSessions(hours.get('B1')!)).toEqual([]);
  });
  it('availability must sit inside one session and not overlap', () => {
    const base = { branchId: 'B1', weekday: 1, validFrom: '2026-01-01' };
    expect(availabilityViolations([{ ...base, startsAt: '09:00', endsAt: '12:00' }], hours)).toEqual([]);
    expect(
      availabilityViolations([{ ...base, startsAt: '12:00', endsAt: '18:00' }], hours)[0]!.message,
    ).toMatch(/working hours/);
    expect(
      availabilityViolations([{ ...base, weekday: 2, startsAt: '09:00', endsAt: '10:00' }], hours),
    ).toHaveLength(1);
    const twice = availabilityViolations(
      [
        { ...base, startsAt: '09:00', endsAt: '11:00' },
        { ...base, startsAt: '10:00', endsAt: '12:00' },
      ],
      hours,
    );
    expect(twice).toEqual([{ index: 1, field: 'startsAt', message: 'Overlaps row 1 on the same day.' }]);
    // Different validity periods may share times.
    expect(
      availabilityViolations(
        [
          { ...base, startsAt: '09:00', endsAt: '11:00', validTo: '2026-03-31' },
          { ...base, startsAt: '09:00', endsAt: '11:00', validFrom: '2026-04-01' },
        ],
        hours,
      ),
    ).toEqual([]);
  });
});
