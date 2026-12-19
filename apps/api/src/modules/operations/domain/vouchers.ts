import { ACCOUNTING_LEDGERS, type LedgerKey } from '@hms/contracts';

/**
 * Accounting vouchers (Phase 16E, R16-50): the day books of issued documents as double-entry vouchers, rendered as a
 * CSV journal or as Tally XML (vouchers to import). Built from records only; nothing is changed (OP-01).
 */

export type VoucherType = 'Sales' | 'Credit Note' | 'Receipt' | 'Payment' | 'Journal' | 'Purchase';
export interface VoucherLine {
  ledger: LedgerKey;
  debitMinor: number;
  creditMinor: number;
}
export interface Voucher {
  type: VoucherType;
  /** What it comes from: bill, credit note, receipt, deposit, refund, settlement, purchase, payroll. */
  source: string;
  number: string;
  date: string;
  narration: string;
  lines: VoucherLine[];
}

const dr = (ledger: LedgerKey, minor: number): VoucherLine => ({ ledger, debitMinor: minor, creditMinor: 0 });
const cr = (ledger: LedgerKey, minor: number): VoucherLine => ({ ledger, debitMinor: 0, creditMinor: minor });
const keep = (lines: VoucherLine[]) => lines.filter((l) => l.debitMinor > 0 || l.creditMinor > 0);
const MODES: Record<string, LedgerKey> = {
  cash: 'cash',
  card: 'card',
  upi: 'upi',
  bank_transfer: 'bank_transfer',
  online: 'online',
  other: 'other',
  deposit: 'patient_advances',
};
export const modeLedger = (mode: string): LedgerKey => MODES[mode] ?? 'other';

export interface BillFact {
  number: string;
  date: string;
  kind: string;
  totalMinor: number;
  taxMinor: number;
  payerMinor: number;
  patient: string;
}
/** Sales: what the patient and the payer owe against income and the tax collected. */
export function billVoucher(b: BillFact): Voucher {
  return {
    type: 'Sales',
    source: 'bill',
    number: b.number,
    date: b.date,
    narration: `Bill ${b.number} · ${b.patient}`,
    lines: keep([
      dr('patient_receivable', b.totalMinor - b.payerMinor),
      dr('payer_receivable', b.payerMinor),
      cr(b.kind === 'pharmacy' ? 'pharmacy_sales' : 'opd_sales', b.totalMinor - b.taxMinor),
      cr('output_tax', b.taxMinor),
    ]),
  };
}
export function creditNoteVoucher(n: BillFact & { kind: string }): Voucher {
  return {
    type: 'Credit Note',
    source: 'credit note',
    number: n.number,
    date: n.date,
    narration: `Credit note ${n.number} · ${n.patient}`,
    lines: keep([
      dr(n.kind === 'pharmacy' ? 'pharmacy_sales' : 'opd_sales', n.totalMinor - n.taxMinor),
      dr('output_tax', n.taxMinor),
      cr('patient_receivable', n.totalMinor - n.payerMinor),
      cr('payer_receivable', n.payerMinor),
    ]),
  };
}
export interface MoneyFact {
  number: string;
  date: string;
  amountMinor: number;
  mode: string;
  patient: string;
  /** Refunds: from an advance deposit rather than a bill. */
  fromDeposit?: boolean;
}
export function receiptVoucher(p: MoneyFact): Voucher {
  const ledger = modeLedger(p.mode);
  return {
    type: ledger === 'patient_advances' ? 'Journal' : 'Receipt',
    source: ledger === 'patient_advances' ? 'deposit applied' : 'receipt',
    number: p.number,
    date: p.date,
    narration: `Receipt ${p.number} · ${p.patient}`,
    lines: [dr(ledger, p.amountMinor), cr('patient_receivable', p.amountMinor)],
  };
}
export function depositVoucher(d: MoneyFact): Voucher {
  return {
    type: 'Receipt',
    source: 'deposit',
    number: d.number,
    date: d.date,
    narration: `Advance deposit ${d.number} · ${d.patient}`,
    lines: [dr(modeLedger(d.mode), d.amountMinor), cr('patient_advances', d.amountMinor)],
  };
}
export function refundVoucher(r: MoneyFact): Voucher {
  return {
    type: 'Payment',
    source: 'refund',
    number: r.number,
    date: r.date,
    narration: `Refund ${r.number} · ${r.patient}`,
    lines: [
      dr(r.fromDeposit ? 'patient_advances' : 'patient_receivable', r.amountMinor),
      cr(modeLedger(r.mode), r.amountMinor),
    ],
  };
}
export interface SettlementFact {
  number: string;
  date: string;
  payer: string;
  receivedMinor: number;
  tdsMinor: number;
  disallowedMinor: number;
  disallowedAction: string | null;
  reference: string | null;
}
/** A payer settlement: money received and TDS deducted; a disallowed part moved to the patient or written off. */
export function settlementVoucher(s: SettlementFact): Voucher {
  const total = s.receivedMinor + s.tdsMinor + s.disallowedMinor;
  return {
    type: 'Receipt',
    source: 'settlement',
    number: s.number,
    date: s.date,
    narration: `Settlement of claim ${s.number} · ${s.payer}${s.reference ? ` · UTR ${s.reference}` : ''}`,
    lines: keep([
      dr('bank_transfer', s.receivedMinor),
      dr('tds_receivable', s.tdsMinor),
      dr(
        s.disallowedAction === 'moved_to_patient' ? 'patient_receivable' : 'claim_write_off',
        s.disallowedMinor,
      ),
      cr('payer_receivable', total),
    ]),
  };
}
export interface PurchaseFact {
  number: string;
  date: string;
  vendor: string;
  invoice: string;
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
}
export function purchaseVoucher(g: PurchaseFact): Voucher {
  return {
    type: 'Purchase',
    source: 'purchase',
    number: g.number,
    date: g.date,
    narration: `Goods receipt ${g.number} · ${g.vendor} invoice ${g.invoice}`,
    lines: keep([
      dr('purchases', g.totalMinor - g.taxMinor),
      dr('input_tax', g.taxMinor),
      cr('vendor_payable', g.totalMinor),
    ]),
  };
}
export interface PayrollFact {
  number: string;
  date: string;
  period: string;
  grossMinor: number;
  deductionsMinor: number;
  netMinor: number;
}
export function payrollVoucher(p: PayrollFact): Voucher {
  return {
    type: 'Journal',
    source: 'payroll',
    number: p.number,
    date: p.date,
    narration: `Payroll ${p.number} for ${p.period}`,
    lines: keep([
      dr('salaries', p.grossMinor),
      cr('salary_payable', p.netMinor),
      cr('salary_deductions', p.deductionsMinor),
    ]),
  };
}

export const balanced = (v: Voucher) =>
  v.lines.reduce((n, l) => n + l.debitMinor, 0) === v.lines.reduce((n, l) => n + l.creditMinor, 0);

const amount = (minor: number) => (minor / 100).toFixed(2);
/**
 * A CSV cell: quoted when needed, and text that a spreadsheet would run as a formula (starting with =, +, -, @, a tab
 * or a carriage return) prefixed with an apostrophe, as in the other report exports. Names and narrations come from
 * users, so an export must never carry a live formula.
 */
export const csvCell = (v: string) => {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** One line per ledger entry: date, voucher type and number, ledger, debit, credit, narration. */
export function toCsv(vouchers: Voucher[], names: Record<string, string>): string {
  const rows = [['Date', 'Voucher type', 'Voucher number', 'Ledger', 'Debit', 'Credit', 'Narration']];
  for (const v of vouchers)
    for (const l of v.lines)
      rows.push([
        v.date,
        v.type,
        v.number,
        names[l.ledger] ?? ACCOUNTING_LEDGERS[l.ledger].default,
        l.debitMinor ? amount(l.debitMinor) : '',
        l.creditMinor ? amount(l.creditMinor) : '',
        v.narration,
      ]);
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

const xml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/**
 * Tally XML import ("Import Data" of vouchers): each entry is debit with ISDEEMEDPOSITIVE Yes and a negative amount,
 * credit with No and a positive amount, as Tally writes them.
 */
export function toTallyXml(vouchers: Voucher[], names: Record<string, string>, company: string): string {
  const out = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ENVELOPE>',
    '<HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>',
    '<BODY><IMPORTDATA>',
    `<REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>${xml(company)}</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC>`,
    '<REQUESTDATA>',
  ];
  for (const v of vouchers) {
    out.push(
      `<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="${xml(v.type)}" ACTION="Create">`,
      `<DATE>${v.date.replace(/-/g, '')}</DATE>`,
      `<VOUCHERTYPENAME>${xml(v.type)}</VOUCHERTYPENAME>`,
      `<VOUCHERNUMBER>${xml(v.number)}</VOUCHERNUMBER>`,
      `<NARRATION>${xml(v.narration)}</NARRATION>`,
    );
    for (const l of v.lines) {
      const debit = l.debitMinor > 0;
      out.push(
        '<ALLLEDGERENTRIES.LIST>',
        `<LEDGERNAME>${xml(names[l.ledger] ?? ACCOUNTING_LEDGERS[l.ledger].default)}</LEDGERNAME>`,
        `<ISDEEMEDPOSITIVE>${debit ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>`,
        `<AMOUNT>${debit ? `-${amount(l.debitMinor)}` : amount(l.creditMinor)}</AMOUNT>`,
        '</ALLLEDGERENTRIES.LIST>',
      );
    }
    out.push('</VOUCHER></TALLYMESSAGE>');
  }
  out.push('</REQUESTDATA>', '</IMPORTDATA></BODY>', '</ENVELOPE>');
  return out.join('\n');
}

/** Bulk-payment CSV accepted by most corporate banking portals (P16-8): one row per payee. */
export function bankCsv(
  rows: { name: string; account: string; ifsc: string; amountMinor: number; reference: string }[],
) {
  const lines = [['Beneficiary name', 'Account number', 'IFSC', 'Amount', 'Reference']];
  for (const r of rows) lines.push([r.name, r.account, r.ifsc, amount(r.amountMinor), r.reference]);
  return lines.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
