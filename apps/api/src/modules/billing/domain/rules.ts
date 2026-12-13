import type { BillingStatus } from '@hms/contracts';

/** Tax on a line, rounded half up to the paisa (R9-5: tariff amounts are before tax). */
export const lineTax = (amountMinor: number, rateBp: number): number =>
  Math.floor((amountMinor * rateBp + 5000) / 10000);

/**
 * Taxable value and tax worked back from a tax-inclusive amount such as an MRP (R13-25):
 * taxable = gross × 10000 / (10000 + rate), rounded half up; tax = gross − taxable.
 */
export const inclusiveSplit = (grossMinor: number, rateBp: number): { taxable: number; tax: number } => {
  const taxable = Math.floor((grossMinor * 10000 * 2 + (10000 + rateBp)) / ((10000 + rateBp) * 2));
  return { taxable, tax: grossMinor - taxable };
};

/** a × num / den rounded half up, for non-negative values. */
export const proportion = (a: number, num: number, den: number): number =>
  den <= 0 ? 0 : Math.floor((a * num * 2 + den) / (den * 2));

/**
 * Spreads a discount over lines in proportion to their value (R13-1), by largest remainder so the parts add up
 * exactly. No line gets more than its own value.
 */
export const spreadDiscount = (amounts: number[], discount: number): number[] => {
  const total = amounts.reduce((s, a) => s + a, 0);
  if (discount <= 0 || total <= 0) return amounts.map(() => 0);
  const d = Math.min(discount, total);
  const parts = amounts.map((a) => Math.floor((a * d) / total));
  let left = d - parts.reduce((s, p) => s + p, 0);
  const order = amounts
    .map((a, i) => ({ i, rem: (a * d) % total }))
    .sort((x, y) => y.rem - x.rem || x.i - y.i);
  for (const { i } of order) {
    if (left <= 0) break;
    if (parts[i]! < amounts[i]!) {
      parts[i]! += 1;
      left -= 1;
    }
  }
  return parts;
};

/** Discount in paise from a percentage (two decimals) or an amount, never above the subtotal. */
export const discountAmount = (subtotal: number, kind: 'percent' | 'amount', value: number): number =>
  Math.min(subtotal, kind === 'percent' ? Math.round((subtotal * Math.round(value * 100)) / 10000) : value);

export interface BillMoney {
  totalMinor: number;
  paidMinor: number;
  creditedMinor: number;
  refundedMinor: number;
  payerMinor: number;
  payerPaidMinor: number;
  creditedPayerMinor: number;
  /** Settlement of the payer share (R15-8). */
  payerTdsMinor?: number;
  payerMovedMinor?: number;
  payerWrittenOffMinor?: number;
}

/**
 * Balances of a bill (R13-3, R13-7). Refunds are paid back to the patient. TDS deducted by the payer counts as
 * settled; a disallowed amount moved to the patient leaves the payer share for the patient's; a written-off amount
 * is owed by nobody (R15-8).
 */
export const billBalances = (b: BillMoney) => {
  const tds = b.payerTdsMinor ?? 0;
  const moved = b.payerMovedMinor ?? 0;
  const writtenOff = b.payerWrittenOffMinor ?? 0;
  const owed = b.totalMinor - b.creditedMinor - writtenOff;
  const kept = b.paidMinor - b.refundedMinor;
  const payerOwed = b.payerMinor - b.creditedPayerMinor - moved - writtenOff;
  const patientOwed = owed - payerOwed;
  const patientKept = kept - b.payerPaidMinor;
  return {
    owed,
    kept,
    balance: Math.max(0, owed - kept - tds),
    refundDue: Math.max(0, kept + tds - owed),
    payerBalance: Math.max(0, payerOwed - b.payerPaidMinor - tds),
    patientBalance: Math.max(0, patientOwed - patientKept),
  };
};

/** Bill status after payments, credit notes, refunds and payer settlement (OP-08, R13-3, R15-8). */
export const billStatusFor = (
  b: Pick<BillMoney, 'totalMinor' | 'paidMinor'> & Partial<BillMoney>,
): 'issued' | 'partially_paid' | 'paid' | 'credited' => {
  const credited = b.creditedMinor ?? 0;
  if (b.totalMinor > 0 && credited >= b.totalMinor) return 'credited';
  const owed = b.totalMinor - credited - (b.payerWrittenOffMinor ?? 0);
  const kept = b.paidMinor - (b.refundedMinor ?? 0) + (b.payerTdsMinor ?? 0);
  if (kept <= 0) return owed === 0 ? 'paid' : 'issued';
  return kept >= owed ? 'paid' : 'partially_paid';
};

/** Tax reversed with part of a line: the rest of the tax when the rest of the value goes (R13-2). */
export const creditTax = (
  line: { amountMinor: number; taxMinor: number },
  done: { amountMinor: number; taxMinor: number },
  amount: number,
): number => {
  const leftAmount = line.amountMinor - done.amountMinor;
  const leftTax = line.taxMinor - done.taxMinor;
  if (amount >= leftAmount) return leftTax;
  return Math.min(leftTax, proportion(line.taxMinor, amount, line.amountMinor));
};

/** The payer's part of a credit note, in proportion to what each share still owes (R13-7). */
export const creditPayerPart = (b: BillMoney, creditTotal: number): number => {
  const owed = b.totalMinor - b.creditedMinor;
  // A payer share already settled with TDS, moved to the patient or written off cannot be credited (R15-8).
  const payerOwed =
    b.payerMinor -
    b.creditedPayerMinor -
    (b.payerTdsMinor ?? 0) -
    (b.payerMovedMinor ?? 0) -
    (b.payerWrittenOffMinor ?? 0);
  if (creditTotal >= owed) return payerOwed;
  return Math.min(payerOwed, proportion(creditTotal, payerOwed, owed));
};

/** Revenue share of a bill line (R13-11): percentage of the discounted value, or a fixed amount per unit. */
export const shareAmount = (
  rule: { basis: 'percent' | 'fixed'; percentBp: number | null; amountMinor: number | null },
  line: { amountMinor: number; quantity: number },
): number =>
  rule.basis === 'percent'
    ? proportion(line.amountMinor, rule.percentBp ?? 0, 10000)
    : (rule.amountMinor ?? 0) * line.quantity;

/**
 * Billing status shown on a visit (R9-1): derived from its charges and bills, never stored.
 * Unbilled charges win; then the weakest payment state of the valid bills. Fully credited bills count as settled.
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
