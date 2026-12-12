import type { BillingStatus } from '@hms/contracts';

/** Tax on a line, rounded half up to the paisa (R9-5: tariff amounts are before tax). */
export const lineTax = (amountMinor: number, rateBp: number): number =>
  Math.floor((amountMinor * rateBp + 5000) / 10000);

/** Bill status after payments (OP-08). */
export const billStatusFor = (totalMinor: number, paidMinor: number): 'issued' | 'partially_paid' | 'paid' =>
  paidMinor <= 0
    ? totalMinor === 0
      ? 'paid'
      : 'issued'
    : paidMinor >= totalMinor
      ? 'paid'
      : 'partially_paid';

/**
 * Billing status shown on a visit (R9-1): derived from its charges and bills, never stored.
 * Unbilled charges win; then the weakest payment state of the valid bills.
 */
export const visitBillingStatus = (
  charges: { status: string }[],
  bills: { status: string }[],
): BillingStatus => {
  if (charges.some((c) => c.status === 'unbilled')) return 'unbilled';
  const valid = bills.filter((b) => b.status !== 'cancelled');
  if (!valid.length) return 'none';
  if (valid.some((b) => b.status === 'issued')) return 'billed';
  if (valid.some((b) => b.status === 'partially_paid')) return 'partially_paid';
  return 'paid';
};
