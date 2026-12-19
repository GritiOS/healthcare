import { z } from 'zod';

/** Phase 16E: operations integrations (docs/phases/PHASE_16_ENTERPRISE_INTEGRATIONS.md §9). */

// ------------------------------------------------------------------------------------------------ accounting (R16-50)
/** The accounts the export posts to, with the ledger name used when the organization has not set its own. */
export const ACCOUNTING_LEDGERS = {
  cash: { label: 'Cash receipts', default: 'Cash' },
  card: { label: 'Card receipts', default: 'Card receipts' },
  upi: { label: 'UPI receipts', default: 'UPI receipts' },
  bank_transfer: { label: 'Bank transfers received', default: 'Bank' },
  online: { label: 'Online (gateway) receipts', default: 'Payment gateway' },
  other: { label: 'Other receipts', default: 'Other receipts' },
  opd_sales: { label: 'Hospital services income', default: 'Hospital services income' },
  pharmacy_sales: { label: 'Pharmacy sales', default: 'Pharmacy sales' },
  output_tax: { label: 'Tax collected on bills', default: 'Output GST' },
  patient_receivable: { label: 'Amounts due from patients', default: 'Patient receivables' },
  payer_receivable: { label: 'Amounts due from payers', default: 'Payer receivables' },
  patient_advances: { label: 'Advance deposits', default: 'Patient advances' },
  tds_receivable: { label: 'TDS deducted by payers', default: 'TDS receivable' },
  claim_write_off: { label: 'Claim amounts written off', default: 'Claim write-offs' },
  purchases: { label: 'Purchases', default: 'Purchases' },
  input_tax: { label: 'Tax paid on purchases', default: 'Input GST' },
  vendor_payable: { label: 'Amounts due to vendors', default: 'Sundry creditors' },
  salaries: { label: 'Salary expense', default: 'Salaries' },
  salary_payable: { label: 'Net salary payable', default: 'Salary payable' },
  salary_deductions: { label: 'Deductions from pay', default: 'Salary deductions payable' },
} as const;
export type LedgerKey = keyof typeof ACCOUNTING_LEDGERS;
export const LEDGER_KEYS = Object.keys(ACCOUNTING_LEDGERS) as LedgerKey[];
export const ledgerListSchema = z.object({
  data: z.array(z.object({ key: z.string(), label: z.string(), name: z.string(), isDefault: z.boolean() })),
});
export const updateLedgersSchema = z.object({
  ledgers: z.partialRecord(
    z.enum(LEDGER_KEYS as [LedgerKey, ...LedgerKey[]]),
    z.string().trim().min(1).max(100),
  ),
});
export const VOUCHER_TYPES = ['Sales', 'Credit Note', 'Receipt', 'Payment', 'Journal', 'Purchase'] as const;
export const accountingQuerySchema = z
  .object({
    from: z.iso.date(),
    to: z.iso.date(),
    hospitalId: z.uuid().optional(),
    format: z.enum(['tally', 'csv']).default('csv'),
  })
  .refine((q) => q.to >= q.from, { path: ['to'], message: 'The end is before the start.' })
  .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 <= 366, {
    path: ['to'],
    message: 'Export at most a year at a time.',
  });
export const accountingPreviewSchema = z.object({
  vouchers: z.number().int(),
  byType: z.array(
    z.object({
      type: z.string(),
      source: z.string(),
      count: z.number().int(),
      amountMinor: z.number().int(),
    }),
  ),
  debitMinor: z.number().int(),
  creditMinor: z.number().int(),
  /** Periods of this range exported before. */
  exportedBefore: z.array(
    z.object({
      from: z.string(),
      to: z.string(),
      format: z.string(),
      at: z.string(),
      by: z.string().nullable(),
    }),
  ),
});
export type AccountingPreview = z.infer<typeof accountingPreviewSchema>;
export const accountingExportLogSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      from: z.string(),
      to: z.string(),
      format: z.enum(['tally', 'csv']),
      vouchers: z.number().int(),
      hospital: z.string().nullable(),
      exportedAt: z.string(),
      exportedBy: z.string().nullable(),
    }),
  ),
});

// ------------------------------------------------------------------------------------------------ bank files (R16-51)
export const bankFileRowSchema = z.object({
  name: z.string(),
  accountLast4: z.string(),
  ifsc: z.string(),
  amountMinor: z.number().int(),
  reference: z.string(),
});
export const bankFilePreviewSchema = z.object({
  rows: z.array(bankFileRowSchema),
  totalMinor: z.number().int(),
  /** Payees left out, with the reason (no bank details). */
  missing: z.array(z.object({ name: z.string(), reason: z.string() })),
});
export type BankFilePreview = z.infer<typeof bankFilePreviewSchema>;
export const vendorPaymentInputSchema = z.object({ goodsReceiptIds: z.array(z.uuid()).min(1).max(500) });
export const vendorBankInputSchema = z.object({
  bankAccount: z
    .string()
    .trim()
    .regex(/^[0-9]{6,18}$/, 'Use 6–18 digits.')
    .nullable(),
  bankIfsc: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Use an 11-character IFSC.')
    .nullable(),
});
export const vendorBankSchema = z.object({
  vendorId: z.string(),
  bankAccountLast4: z.string().nullable(),
  bankIfsc: z.string().nullable(),
});
export const bankFileLogSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(['payroll', 'vendor']),
      reference: z.string(),
      rows: z.number().int(),
      totalMinor: z.number().int(),
      skipped: z.number().int(),
      createdAt: z.string(),
      createdBy: z.string().nullable(),
    }),
  ),
});

// ------------------------------------------------------------------------------------------------ biometric devices (R16-52)
export const biometricDeviceInputSchema = z.object({
  branchId: z.uuid(),
  code: z
    .string()
    .trim()
    .regex(/^[A-Z0-9][A-Z0-9-]{1,19}$/, 'Capital letters, digits and hyphens, 2 to 20.'),
  name: z.string().trim().min(2).max(100),
});
export const biometricDeviceSchema = z.object({
  id: z.string(),
  branch: z.object({ id: z.string(), name: z.string() }),
  code: z.string(),
  name: z.string(),
  keyPrefix: z.string(),
  isActive: z.boolean(),
  lastSeenAt: z.string().nullable(),
  createdAt: z.string(),
});
export type BiometricDevice = z.infer<typeof biometricDeviceSchema>;
export const biometricDeviceListSchema = z.object({ data: z.array(biometricDeviceSchema) });
/** The key is shown once; only its hash is kept. */
export const biometricDeviceCreatedSchema = biometricDeviceSchema.extend({ key: z.string() });
export const punchesInputSchema = z.object({
  punches: z
    .array(
      z.object({
        /** The employee number enrolled on the device. */
        employee: z.string().trim().min(1).max(40),
        at: z.iso.datetime({ offset: true }),
      }),
    )
    .min(1)
    .max(1000),
});
export const punchesResultSchema = z.object({
  accepted: z.number().int(),
  duplicates: z.number().int(),
  /** OP-02: punches refused (and logged), with the reason. */
  refused: z.array(z.object({ employee: z.string(), at: z.string(), reason: z.string() })),
  /** Days whose attendance was written from the punches (first in, last out). */
  days: z.number().int(),
});
export const punchLogSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      employee: z.string(),
      punchedAt: z.string(),
      workDate: z.string().nullable(),
      outcome: z.enum(['accepted', 'refused', 'duplicate']),
      reason: z.string().nullable(),
      receivedAt: z.string(),
    }),
  ),
});

// ------------------------------------------------------------------------------------------------ barcodes (R16-53)
export const barcodeLookupSchema = z.object({
  /** What the scan matched: a medicine by its barcode, a batch by its number, or nothing. */
  match: z.enum(['medicine', 'batch', 'none']),
  medicine: z.object({ id: z.string(), name: z.string() }).nullable(),
  batch: z
    .object({ id: z.string(), batchNo: z.string(), expiryDate: z.string().nullable(), available: z.number() })
    .nullable(),
});
export type BarcodeLookup = z.infer<typeof barcodeLookupSchema>;

// ------------------------------------------------------------------------------------------------ discharge summary (R16-54)
export const shareDischargeSummarySchema = z.object({
  channels: z.array(z.enum(['email', 'whatsapp'])).min(1),
  /** Defaults to the patient's email; required when the patient has none. */
  email: z.email().max(254).optional(),
});
export const dischargeShareListSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      channel: z.enum(['email', 'whatsapp']),
      recipient: z.string(),
      sharedAt: z.string(),
      sharedBy: z.string().nullable(),
    }),
  ),
  /** Whether the summary was also announced to ABDM (patient with a verified ABHA and ABDM connected). */
  abdm: z.enum(['linked', 'not_applicable']).optional(),
});
