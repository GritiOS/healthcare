import { describe, expect, it } from 'vitest';
import { addCycle, buildLines, remainingFraction, taxOf, upgradeCharge } from './billing';
import { evaluateStatus, StatusInputs } from './lifecycle';

const d = (s: string) => new Date(s);
const DAY = 86_400_000;

describe('billing arithmetic', () => {
  it('adds calendar months and clamps month ends', () => {
    expect(addCycle(d('2026-01-31T00:00:00Z'), 'monthly').toISOString()).toBe('2026-02-28T00:00:00.000Z');
    expect(addCycle(d('2026-03-15T10:00:00Z'), 'annual').toISOString()).toBe('2027-03-15T10:00:00.000Z');
  });
  it('computes GST and invoice totals in paise', () => {
    expect(taxOf(99900, 1800)).toBe(17982);
    const inv = buildLines([
      { description: 'Plan', quantity: 1, unitAmountMinor: 99900, taxRateBp: 1800 },
      { description: 'Add-on', quantity: 2, unitAmountMinor: 50000, taxRateBp: 1800 },
    ]);
    expect(inv).toMatchObject({ subtotalMinor: 199900, taxMinor: 35982, totalMinor: 235882 });
  });
  it('prorates an upgrade within the same cycle by remaining days', () => {
    const start = d('2026-12-01T00:00:00Z');
    const end = d('2026-12-31T00:00:00Z');
    expect(remainingFraction(start, end, d('2026-12-16T00:00:00Z'))).toBe(0.5);
    expect(
      upgradeCharge({
        oldAmount: 100000,
        oldCycle: 'monthly',
        newAmount: 300000,
        newCycle: 'monthly',
        periodStart: start,
        periodEnd: end,
        now: d('2026-12-16T00:00:00Z'),
      }),
    ).toEqual({
      amountMinor: 100000,
      restartPeriod: false,
    });
  });
  it('credits the unused part when the cycle changes', () => {
    const r = upgradeCharge({
      oldAmount: 120000,
      oldCycle: 'monthly',
      newAmount: 1200000,
      newCycle: 'annual',
      periodStart: d('2026-12-01T00:00:00Z'),
      periodEnd: d('2026-12-31T00:00:00Z'),
      now: d('2026-12-16T00:00:00Z'),
    });
    expect(r).toEqual({ amountMinor: 1140000, restartPeriod: true });
  });
});

describe('subscription status rules', () => {
  const base: StatusInputs = {
    status: 'active',
    isTrial: false,
    trialEndsAt: null,
    statusChangedAt: d('2026-01-01T00:00:00Z'),
    cancelledAt: null,
    oldestUnpaidDueAt: null,
    graceDays: 7,
    restrictedDays: 15,
    exitReadOnlyDays: 90,
  };
  it('trial → expired → suspended (SR-07)', () => {
    const t = { ...base, status: 'trialing' as const, isTrial: true, trialEndsAt: d('2026-02-01T00:00:00Z') };
    expect(evaluateStatus(t, d('2026-01-31T23:00:00Z')).status).toBe('trialing');
    expect(evaluateStatus(t, d('2026-02-02T00:00:00Z')).status).toBe('expired');
    expect(evaluateStatus(t, new Date(d('2026-02-01T00:00:00Z').getTime() + 15 * DAY)).status).toBe(
      'suspended',
    );
  });
  it('overdue → past due → restricted → suspended; paid → active (SR-06)', () => {
    const due = d('2026-03-01T00:00:00Z');
    const s = { ...base, oldestUnpaidDueAt: due };
    expect(evaluateStatus(s, d('2026-02-28T00:00:00Z')).status).toBe('active');
    expect(evaluateStatus(s, new Date(due.getTime() + 1 * DAY)).status).toBe('past_due');
    expect(evaluateStatus(s, new Date(due.getTime() + 7 * DAY)).status).toBe('restricted');
    expect(evaluateStatus(s, new Date(due.getTime() + 22 * DAY)).status).toBe('suspended');
    expect(evaluateStatus({ ...s, oldestUnpaidDueAt: null }, new Date(due.getTime() + 30 * DAY)).status).toBe(
      'active',
    );
  });
  it('cancelled stays read-only for 90 days, then archived (SR-09, D-10)', () => {
    const c = { ...base, status: 'cancelled' as const, cancelledAt: d('2026-04-01T00:00:00Z') };
    expect(evaluateStatus(c, d('2026-06-29T00:00:00Z')).status).toBe('cancelled');
    expect(evaluateStatus(c, d('2026-06-30T00:00:00Z')).status).toBe('archived');
  });
});
