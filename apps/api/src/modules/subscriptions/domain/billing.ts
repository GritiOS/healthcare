/** Pure billing arithmetic (amounts in minor units, i.e. paise). */

export type Cycle = 'monthly' | 'annual';

/** Adds one billing cycle to a date (calendar months; end-of-month dates clamp). */
export function addCycle(start: Date, cycle: Cycle, count = 1): Date {
  const months = (cycle === 'annual' ? 12 : 1) * count;
  const d = new Date(start.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

/** Price per month, used to decide whether a change is an upgrade (immediate) or a downgrade (period end). */
export const monthlyEquivalent = (amountMinor: number, cycle: Cycle) =>
  cycle === 'annual' ? amountMinor / 12 : amountMinor;

/** GST on a line, rounded to the nearest paisa (rate in basis points). */
export const taxOf = (amountMinor: number, taxRateBp: number) =>
  Math.round((amountMinor * taxRateBp) / 10000);

const DAY = 86_400_000;

/** Share of the period still unused at `now`, by whole days (0…1). */
export function remainingFraction(periodStart: Date, periodEnd: Date, now: Date): number {
  const total = Math.max(1, Math.round((periodEnd.getTime() - periodStart.getTime()) / DAY));
  const left = Math.max(0, Math.round((periodEnd.getTime() - now.getTime()) / DAY));
  return Math.min(1, left / total);
}

/**
 * Amount to invoice for an immediate upgrade (SR-04):
 * - same cycle: the price difference for the remaining days of the current period;
 * - cycle change: a new period starts now; the new price minus a credit for the unused part of the old period.
 */
export function upgradeCharge(input: {
  oldAmount: number;
  oldCycle: Cycle;
  newAmount: number;
  newCycle: Cycle;
  periodStart: Date;
  periodEnd: Date;
  now: Date;
}): { amountMinor: number; restartPeriod: boolean } {
  const fraction = remainingFraction(input.periodStart, input.periodEnd, input.now);
  if (input.oldCycle === input.newCycle) {
    return {
      amountMinor: Math.max(0, Math.round((input.newAmount - input.oldAmount) * fraction)),
      restartPeriod: false,
    };
  }
  return {
    amountMinor: Math.max(0, Math.round(input.newAmount - input.oldAmount * fraction)),
    restartPeriod: true,
  };
}

export interface LineInput {
  description: string;
  quantity: number;
  unitAmountMinor: number;
  taxRateBp: number;
}

export function buildLines(items: LineInput[]) {
  const lines = items.map((i) => {
    const amountMinor = Math.round(i.unitAmountMinor * i.quantity);
    return { ...i, amountMinor, taxMinor: taxOf(amountMinor, i.taxRateBp) };
  });
  const subtotalMinor = lines.reduce((s, l) => s + l.amountMinor, 0);
  const taxMinor = lines.reduce((s, l) => s + l.taxMinor, 0);
  return { lines, subtotalMinor, taxMinor, totalMinor: subtotalMinor + taxMinor };
}
