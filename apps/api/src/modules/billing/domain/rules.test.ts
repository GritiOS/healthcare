import { describe, expect, it } from 'vitest';
import { billStatusFor, lineTax, visitBillingStatus } from './rules';

describe('billing rules', () => {
  it('rounds tax half up to the paisa', () => {
    expect(lineTax(50000, 1800)).toBe(9000);
    expect(lineTax(333, 500)).toBe(17);
    expect(lineTax(330, 500)).toBe(17);
    expect(lineTax(329, 500)).toBe(16);
    expect(lineTax(100, 0)).toBe(0);
  });
  it('derives bill status from payments', () => {
    expect(billStatusFor(1000, 0)).toBe('issued');
    expect(billStatusFor(1000, 400)).toBe('partially_paid');
    expect(billStatusFor(1000, 1000)).toBe('paid');
    expect(billStatusFor(0, 0)).toBe('paid');
  });
  it('derives the visit billing status', () => {
    expect(visitBillingStatus([], [])).toBe('none');
    expect(visitBillingStatus([{ status: 'unbilled' }], [{ status: 'paid' }])).toBe('unbilled');
    expect(visitBillingStatus([{ status: 'billed' }], [{ status: 'issued' }])).toBe('billed');
    expect(
      visitBillingStatus([{ status: 'billed' }], [{ status: 'partially_paid' }, { status: 'paid' }]),
    ).toBe('partially_paid');
    expect(visitBillingStatus([{ status: 'cancelled' }], [{ status: 'cancelled' }])).toBe('none');
    expect(visitBillingStatus([{ status: 'billed' }], [{ status: 'paid' }])).toBe('paid');
  });
});
