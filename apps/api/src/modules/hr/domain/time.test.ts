import { describe, expect, it } from 'vitest';
import { csvFields, localTime, minutesBetween, zonedInstant } from './time';

describe('HR time helpers', () => {
  it('reads a wall-clock time in the branch time zone', () => {
    expect(zonedInstant('2026-11-03', '09:25', 'Asia/Kolkata').toISOString()).toBe(
      '2026-11-03T03:55:00.000Z',
    );
    // Seconds from a database time value are ignored.
    expect(zonedInstant('2026-11-03', '22:00:00', 'Asia/Kolkata').toISOString()).toBe(
      '2026-11-03T16:30:00.000Z',
    );
    expect(zonedInstant('2026-11-03', '00:15', 'Asia/Kolkata').toISOString()).toBe(
      '2026-11-02T18:45:00.000Z',
    );
  });

  it('follows daylight saving time where a zone has it', () => {
    expect(zonedInstant('2026-01-15', '12:00', 'Europe/London').toISOString()).toBe(
      '2026-01-15T12:00:00.000Z',
    );
    expect(zonedInstant('2026-07-15', '12:00', 'Europe/London').toISOString()).toBe(
      '2026-07-15T11:00:00.000Z',
    );
    // The morning the clocks go forward (01:00 UTC on 29 March 2026).
    expect(zonedInstant('2026-03-29', '09:00', 'Europe/London').toISOString()).toBe(
      '2026-03-29T08:00:00.000Z',
    );
    expect(zonedInstant('2026-07-15', '09:00', 'America/New_York').toISOString()).toBe(
      '2026-07-15T13:00:00.000Z',
    );
  });

  it('shows an instant as local HH:MM and counts minutes between instants', () => {
    const at = new Date('2026-11-03T03:55:00.000Z');
    expect(localTime(at, 'Asia/Kolkata')).toBe('09:25');
    expect(localTime(new Date('2026-11-03T18:40:00.000Z'), 'Asia/Kolkata')).toBe('00:10');
    expect(minutesBetween(at, new Date('2026-11-03T12:25:00.000Z'))).toBe(510);
    expect(minutesBetween(new Date('2026-11-03T12:25:00.000Z'), at)).toBe(-510);
  });

  it('splits CSV lines from biometric exports', () => {
    expect(csvFields('EMP00001,2026-11-03,P,09:02,17:45')).toEqual([
      'EMP00001',
      '2026-11-03',
      'P',
      '09:02',
      '17:45',
    ]);
    expect(csvFields(' EMP00001 , 03/11/2026 , A ,, ')).toEqual(['EMP00001', '03/11/2026', 'A', '', '']);
    expect(csvFields('"Joseph, Anitha",P')).toEqual(['Joseph, Anitha', 'P']);
    expect(csvFields('"said ""late""",HD')).toEqual(['said "late"', 'HD']);
    expect(csvFields('')).toEqual(['']);
  });
});
