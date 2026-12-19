import { describe, expect, it } from 'vitest';
import { addDays, daysBetween, previousRange } from './analytics.service';
import { localDate, reportPeriod } from './report-schedules.service';

describe('dashboard ranges (R16-1)', () => {
  it('compares a range with the range of the same length just before', () => {
    expect(previousRange('2026-12-01', '2026-12-31')).toEqual({ from: '2026-10-31', to: '2026-11-30' });
    expect(previousRange('2026-03-01', '2026-03-01')).toEqual({ from: '2026-02-28', to: '2026-02-28' });
    expect(previousRange('2024-03-01', '2024-03-07')).toEqual({ from: '2024-02-23', to: '2024-02-29' });
    expect(daysBetween('2026-01-01', '2026-12-31')).toBe(365);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('scheduled report periods (R16-9)', () => {
  it('covers yesterday, the previous Monday to Sunday, or the previous month', () => {
    // 2026-12-16 is a Wednesday.
    expect(reportPeriod('daily', '2026-12-16')).toEqual({ from: '2026-12-15', to: '2026-12-15' });
    expect(reportPeriod('weekly', '2026-12-16')).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect(reportPeriod('weekly', '2026-12-14')).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect(reportPeriod('monthly', '2026-12-01')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(reportPeriod('monthly', '2026-03-01')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(reportPeriod('monthly', '2027-01-01')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });

  it('reads the date in the scope time zone', () => {
    const at = new Date('2026-12-15T20:00:00Z');
    expect(localDate(at, 'Asia/Kolkata')).toBe('2026-12-16');
    expect(localDate(at, 'America/New_York')).toBe('2026-12-15');
  });
});
