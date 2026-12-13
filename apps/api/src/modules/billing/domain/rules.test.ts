import { describe, expect, it } from 'vitest';
import {
  billBalances,
  billStatusFor,
  creditPayerPart,
  creditTax,
  discountAmount,
  lineTax,
  shareAmount,
  spreadDiscount,
  visitBillingStatus,
} from './rules';

describe('billing rules', () => {
  it('rounds tax half up to the paisa', () => {
    expect(lineTax(50000, 1800)).toBe(9000);
    expect(lineTax(333, 500)).toBe(17);
    expect(lineTax(330, 500)).toBe(17);
    expect(lineTax(329, 500)).toBe(16);
    expect(lineTax(100, 0)).toBe(0);
  });
  it('derives bill status from payments', () => {
    expect(billStatusFor({ totalMinor: 1000, paidMinor: 0 })).toBe('issued');
    expect(billStatusFor({ totalMinor: 1000, paidMinor: 400 })).toBe('partially_paid');
    expect(billStatusFor({ totalMinor: 1000, paidMinor: 1000 })).toBe('paid');
    expect(billStatusFor({ totalMinor: 0, paidMinor: 0 })).toBe('paid');
  });
  it('derives bill status after credit notes and refunds (R13-3)', () => {
    expect(billStatusFor({ totalMinor: 1000, paidMinor: 600, creditedMinor: 400 })).toBe('paid');
    expect(billStatusFor({ totalMinor: 1000, paidMinor: 0, creditedMinor: 1000 })).toBe('credited');
    expect(billStatusFor({ totalMinor: 1000, paidMinor: 1000, creditedMinor: 300, refundedMinor: 300 })).toBe(
      'paid',
    );
    expect(billStatusFor({ totalMinor: 1000, paidMinor: 500, creditedMinor: 200, refundedMinor: 500 })).toBe(
      'issued',
    );
  });
  it('computes balances, refund due and shares', () => {
    const b = {
      totalMinor: 1000,
      paidMinor: 1000,
      creditedMinor: 300,
      refundedMinor: 100,
      payerMinor: 0,
      payerPaidMinor: 0,
      creditedPayerMinor: 0,
    };
    expect(billBalances(b)).toMatchObject({ balance: 0, refundDue: 200, patientBalance: 0 });
    const p = { ...b, paidMinor: 200, creditedMinor: 0, refundedMinor: 0, payerMinor: 600 };
    expect(billBalances(p)).toMatchObject({ balance: 800, payerBalance: 600, patientBalance: 200 });
    expect(creditPayerPart(p, 500)).toBe(300);
    expect(creditPayerPart(p, 1000)).toBe(600);
  });
  it('settles the payer share with TDS, a move to the patient or a write-off (R15-8)', () => {
    const b = {
      totalMinor: 1000,
      paidMinor: 0,
      creditedMinor: 0,
      refundedMinor: 0,
      payerMinor: 1000,
      payerPaidMinor: 0,
      creditedPayerMinor: 0,
    };
    const settled = { ...b, paidMinor: 700, payerPaidMinor: 700, payerTdsMinor: 100, payerMovedMinor: 150 };
    expect(billBalances(settled)).toMatchObject({ balance: 200, payerBalance: 50, patientBalance: 150 });
    expect(billStatusFor(settled)).toBe('partially_paid');
    const off = { ...settled, payerMovedMinor: 0, payerWrittenOffMinor: 200 };
    expect(billBalances(off)).toMatchObject({ owed: 800, balance: 0, payerBalance: 0, patientBalance: 0 });
    expect(billStatusFor(off)).toBe('paid');
    expect(creditPayerPart(settled, 1000)).toBe(750);
  });
  it('spreads a discount over lines exactly (R13-1)', () => {
    expect(spreadDiscount([1000, 2000], 300)).toEqual([100, 200]);
    expect(spreadDiscount([1, 1, 1], 2)).toEqual([1, 1, 0]);
    expect(spreadDiscount([500, 300], 10_000)).toEqual([500, 300]);
    expect(spreadDiscount([700, 300], 0)).toEqual([0, 0]);
    const parts = spreadDiscount([333, 333, 334], 101);
    expect(parts.reduce((s, x) => s + x, 0)).toBe(101);
    expect(discountAmount(10_000, 'percent', 12.5)).toBe(1250);
    expect(discountAmount(10_000, 'amount', 20_000)).toBe(10_000);
  });
  it('reverses tax in proportion and leaves no remainder (R13-2)', () => {
    const line = { amountMinor: 1000, taxMinor: 185 };
    expect(creditTax(line, { amountMinor: 0, taxMinor: 0 }, 500)).toBe(93);
    expect(creditTax(line, { amountMinor: 500, taxMinor: 93 }, 500)).toBe(92);
  });
  it('computes revenue share (R13-11)', () => {
    expect(
      shareAmount(
        { basis: 'percent', percentBp: 2500, amountMinor: null },
        { amountMinor: 1001, quantity: 1 },
      ),
    ).toBe(250);
    expect(
      shareAmount({ basis: 'fixed', percentBp: null, amountMinor: 5000 }, { amountMinor: 1, quantity: 3 }),
    ).toBe(15000);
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
