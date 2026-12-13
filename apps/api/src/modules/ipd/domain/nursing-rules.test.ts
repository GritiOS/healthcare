import { describe, expect, it } from 'vitest';
import { doseTimes, lateBy, localDayRange, openDoseState, orderEnd, zonedInstant } from './nursing-rules';

const IST = 'Asia/Kolkata';
const NY = 'America/New_York';

describe('zonedInstant', () => {
  it('converts a local time to UTC', () => {
    expect(zonedInstant('2026-12-13', '08:00', IST).toISOString()).toBe('2026-12-13T02:30:00.000Z');
    expect(zonedInstant('2026-12-13', '00:00', IST).toISOString()).toBe('2026-12-12T18:30:00.000Z');
  });
  it('follows daylight saving', () => {
    expect(zonedInstant('2026-07-01', '08:00', NY).toISOString()).toBe('2026-07-01T12:00:00.000Z');
    expect(zonedInstant('2026-12-01', '08:00', NY).toISOString()).toBe('2026-12-01T13:00:00.000Z');
  });
});

describe('doseTimes (R14-20)', () => {
  const base = { prn: false, times: ['08:00', '20:00'], endAt: null, stoppedAt: null };
  const day = localDayRange('2026-12-13', 1, IST);

  it('lists the frequency times of the day from the start', () => {
    const o = { ...base, startAt: new Date('2026-12-13T04:00:00Z') }; // 09:30 IST
    expect(doseTimes(o, day.from, day.to, IST).map((d) => d.toISOString())).toEqual([
      '2026-12-13T14:30:00.000Z',
    ]);
  });
  it('includes a dose at the start time and stops at the stop', () => {
    const o = {
      ...base,
      startAt: new Date('2026-12-13T02:30:00Z'),
      stoppedAt: new Date('2026-12-13T14:30:00Z'),
    };
    expect(doseTimes(o, day.from, day.to, IST).map((d) => d.toISOString())).toEqual([
      '2026-12-13T02:30:00.000Z',
    ]);
  });
  it('spans several days and ends at the earlier of end and stop', () => {
    const o = {
      ...base,
      startAt: new Date('2026-12-12T00:00:00Z'),
      endAt: new Date('2026-12-15T00:00:00Z'),
      stoppedAt: new Date('2026-12-14T00:00:00Z'),
    };
    const r = localDayRange('2026-12-12', 4, IST);
    expect(doseTimes(o, r.from, r.to, IST)).toHaveLength(4); // 12th and 13th, 08:00 and 20:00
    expect(orderEnd(o)?.toISOString()).toBe('2026-12-14T00:00:00.000Z');
  });
  it('gives no schedule for an as-needed order', () => {
    expect(doseTimes({ ...base, prn: true, startAt: day.from }, day.from, day.to, IST)).toEqual([]);
  });
});

describe('dose state and late entries (R14-21, NU-02)', () => {
  const at = new Date('2026-12-13T02:30:00Z');
  it('moves from upcoming to due to overdue', () => {
    expect(openDoseState(at, new Date('2026-12-13T02:00:00Z'), 60)).toBe('upcoming');
    expect(openDoseState(at, new Date('2026-12-13T03:30:00Z'), 60)).toBe('due');
    expect(openDoseState(at, new Date('2026-12-13T03:31:00Z'), 60)).toBe('overdue');
  });
  it('flags entries recorded more than the window after the fact', () => {
    expect(lateBy(at, new Date('2026-12-13T03:30:00Z'), 60)).toBeNull();
    expect(lateBy(at, new Date('2026-12-13T04:00:00Z'), 60)).toBe(90);
  });
});
