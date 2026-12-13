import { describe, expect, it } from 'vitest';
import { addDays, bedDays, lengthOfStayDays, localParts } from './rules';

const tz = 'Asia/Kolkata';
// IST is UTC+05:30.
const ist = (s: string) => new Date(`${s}+05:30`);
const stay = (id: string, categoryId: string, from: string, to: string | null) => ({
  id,
  categoryId,
  fromAt: ist(from),
  toAt: to ? ist(to) : null,
});

describe('ipd rules', () => {
  it('reads local dates and times', () => {
    expect(localParts(ist('2026-03-01T23:30:00'), tz)).toEqual({ date: '2026-03-01', time: '23:30' });
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
  });

  it('charges complete days of an open stay at the category held at midnight', () => {
    const days = bedDays({
      admittedAt: ist('2026-03-01T22:00:00'),
      stays: [
        stay('a', 'general', '2026-03-01T22:00:00', '2026-03-02T15:00:00'),
        stay('b', 'private', '2026-03-02T15:00:00', null),
      ],
      at: ist('2026-03-04T09:00:00'),
      mode: 'open',
      checkoutTime: '12:00',
      timeZone: tz,
    });
    expect(days).toEqual([
      { day: '2026-03-01', stayId: 'a', categoryId: 'general' },
      { day: '2026-03-02', stayId: 'b', categoryId: 'private' },
      { day: '2026-03-03', stayId: 'b', categoryId: 'private' },
    ]);
  });

  it('charges the discharge day only after the check-out time', () => {
    const base = {
      admittedAt: ist('2026-03-01T10:00:00'),
      stays: [stay('a', 'general', '2026-03-01T10:00:00', null)],
      mode: 'final' as const,
      checkoutTime: '12:00',
      timeZone: tz,
    };
    expect(bedDays({ ...base, at: ist('2026-03-03T11:30:00') }).map((d) => d.day)).toEqual([
      '2026-03-01',
      '2026-03-02',
    ]);
    expect(bedDays({ ...base, at: ist('2026-03-03T12:30:00') }).map((d) => d.day)).toEqual([
      '2026-03-01',
      '2026-03-02',
      '2026-03-03',
    ]);
  });

  it('always charges the admission day, even for a same-day discharge', () => {
    const days = bedDays({
      admittedAt: ist('2026-03-01T08:00:00'),
      stays: [stay('a', 'icu', '2026-03-01T08:00:00', '2026-03-01T10:00:00')],
      at: ist('2026-03-01T10:00:00'),
      mode: 'final',
      checkoutTime: '12:00',
      timeZone: tz,
    });
    expect(days).toEqual([{ day: '2026-03-01', stayId: 'a', categoryId: 'icu' }]);
  });

  it('does not charge days without a bed', () => {
    const days = bedDays({
      admittedAt: ist('2026-03-01T08:00:00'),
      stays: [stay('a', 'general', '2026-03-02T09:00:00', null)],
      at: ist('2026-03-04T08:00:00'),
      mode: 'open',
      checkoutTime: '12:00',
      timeZone: tz,
    });
    expect(days.map((d) => d.day)).toEqual(['2026-03-02', '2026-03-03']);
  });

  it('uses the bed held at discharge for the discharge day', () => {
    const days = bedDays({
      admittedAt: ist('2026-03-01T08:00:00'),
      stays: [
        stay('a', 'general', '2026-03-01T08:00:00', '2026-03-02T09:00:00'),
        stay('b', 'icu', '2026-03-02T09:00:00', '2026-03-02T18:00:00'),
      ],
      at: ist('2026-03-02T18:00:00'),
      mode: 'final',
      checkoutTime: '12:00',
      timeZone: tz,
    });
    expect(days).toEqual([
      { day: '2026-03-01', stayId: 'a', categoryId: 'general' },
      { day: '2026-03-02', stayId: 'b', categoryId: 'icu' },
    ]);
  });

  it('counts whole or part days of stay', () => {
    expect(lengthOfStayDays(ist('2026-03-01T08:00:00'), ist('2026-03-01T09:00:00'))).toBe(1);
    expect(lengthOfStayDays(ist('2026-03-01T08:00:00'), ist('2026-03-03T09:00:00'))).toBe(3);
  });
});
