import { describe, expect, it } from 'vitest';
import { formatNumber, periodFor, validateTemplate } from './numbering';

const IST = 'Asia/Kolkata';

describe('periodFor', () => {
  it('uses the Indian financial year (April start)', () => {
    expect(periodFor('financial_year', new Date('2026-03-31T12:00:00Z'), 4, IST)).toBe('2025-26');
    expect(periodFor('financial_year', new Date('2026-04-01T00:00:00Z'), 4, IST)).toBe('2026-27');
  });
  it('evaluates the period in the branch time zone, not UTC', () => {
    // 2026-03-31T19:00Z is already 1 April 00:30 in India.
    expect(periodFor('financial_year', new Date('2026-03-31T19:00:00Z'), 4, IST)).toBe('2026-27');
  });
  it('supports calendar-year financial years and other policies', () => {
    expect(periodFor('financial_year', new Date('2026-06-01T00:00:00Z'), 1, IST)).toBe('2026');
    expect(periodFor('yearly', new Date('2026-06-01T00:00:00Z'), 4, IST)).toBe('2026');
    expect(periodFor('monthly', new Date('2026-06-01T00:00:00Z'), 4, IST)).toBe('2026-06');
    expect(periodFor('never', new Date(), 4, IST)).toBe('');
  });
});

describe('formatNumber', () => {
  it('formats tokens and codes', () => {
    const out = formatNumber('{BRANCH}/OP/{FY}/{SEQ:6}', {
      seq: 123,
      date: new Date('2026-12-11T05:00:00Z'),
      timeZone: IST,
      fyStartMonth: 4,
      codes: { BRANCH: 'BLR1' },
    });
    expect(out).toBe('BLR1/OP/2026-27/000123');
  });
  it('rejects unknown tokens', () => {
    expect(() =>
      formatNumber('{FOO}-{SEQ}', { seq: 1, date: new Date(), timeZone: IST, fyStartMonth: 4 }),
    ).toThrow();
  });
  it('requires a sequence token in templates', () => {
    expect(validateTemplate('INV-{YYYY}')).toBe(false);
    expect(validateTemplate('INV-{YYYY}-{SEQ:5}')).toBe(true);
  });
});
