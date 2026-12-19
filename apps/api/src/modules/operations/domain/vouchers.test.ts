import { describe, expect, it } from 'vitest';
import {
  balanced,
  bankCsv,
  billVoucher,
  csvCell,
  creditNoteVoucher,
  depositVoucher,
  payrollVoucher,
  purchaseVoucher,
  receiptVoucher,
  refundVoucher,
  settlementVoucher,
  toCsv,
  toTallyXml,
} from './vouchers';

const total = (v: ReturnType<typeof billVoucher>, side: 'debitMinor' | 'creditMinor') =>
  v.lines.reduce((t, l) => t + l[side], 0);

describe('accounting vouchers (R16-50)', () => {
  it('posts every day-book document as a balanced voucher to the right accounts', () => {
    const bill = billVoucher({
      number: 'B1',
      date: '2026-12-01',
      kind: 'opd',
      totalMinor: 118000,
      taxMinor: 18000,
      payerMinor: 50000,
      patient: 'A',
    });
    expect(bill.lines).toEqual([
      { ledger: 'patient_receivable', debitMinor: 68000, creditMinor: 0 },
      { ledger: 'payer_receivable', debitMinor: 50000, creditMinor: 0 },
      { ledger: 'opd_sales', debitMinor: 0, creditMinor: 100000 },
      { ledger: 'output_tax', debitMinor: 0, creditMinor: 18000 },
    ]);
    const pharmacy = billVoucher({
      number: 'B2',
      date: '2026-12-01',
      kind: 'pharmacy',
      totalMinor: 5000,
      taxMinor: 0,
      payerMinor: 0,
      patient: 'A',
    });
    expect(pharmacy.lines.map((l) => l.ledger)).toEqual(['patient_receivable', 'pharmacy_sales']);
    const settlement = settlementVoucher({
      number: 'C1',
      date: '2026-12-05',
      payer: 'Insurer',
      receivedMinor: 40000,
      tdsMinor: 4000,
      disallowedMinor: 6000,
      disallowedAction: 'written_off',
      reference: 'UTR9',
    });
    expect(settlement.lines).toEqual([
      { ledger: 'bank_transfer', debitMinor: 40000, creditMinor: 0 },
      { ledger: 'tds_receivable', debitMinor: 4000, creditMinor: 0 },
      { ledger: 'claim_write_off', debitMinor: 6000, creditMinor: 0 },
      { ledger: 'payer_receivable', debitMinor: 0, creditMinor: 50000 },
    ]);
    expect(
      settlementVoucher({
        number: 'C2',
        date: '2026-12-05',
        payer: 'I',
        receivedMinor: 0,
        tdsMinor: 0,
        disallowedMinor: 500,
        disallowedAction: 'moved_to_patient',
        reference: null,
      }).lines[0]!.ledger,
    ).toBe('patient_receivable');
    const all = [
      bill,
      pharmacy,
      settlement,
      creditNoteVoucher({
        number: 'N1',
        date: '2026-12-02',
        kind: 'opd',
        totalMinor: 11800,
        taxMinor: 1800,
        payerMinor: 0,
        patient: 'A',
      }),
      receiptVoucher({ number: 'R1', date: '2026-12-02', amountMinor: 68000, mode: 'upi', patient: 'A' }),
      receiptVoucher({ number: 'R2', date: '2026-12-02', amountMinor: 1000, mode: 'deposit', patient: 'A' }),
      depositVoucher({ number: 'D1', date: '2026-12-02', amountMinor: 20000, mode: 'cash', patient: 'A' }),
      refundVoucher({
        number: 'F1',
        date: '2026-12-03',
        amountMinor: 3000,
        mode: 'cash',
        patient: 'A',
        fromDeposit: true,
      }),
      purchaseVoucher({
        number: 'G1',
        date: '2026-12-04',
        vendor: 'V',
        invoice: 'INV1',
        subtotalMinor: 10000,
        taxMinor: 1200,
        totalMinor: 11200,
      }),
      payrollVoucher({
        number: 'P1',
        date: '2026-12-31',
        period: '2026-12',
        grossMinor: 3000000,
        deductionsMinor: 200000,
        netMinor: 2800000,
      }),
    ];
    for (const v of all) expect(balanced(v), `${v.source} ${v.number}`).toBe(true);
    // A payment from an advance deposit moves the advance to the bill; a deposit refund comes out of advances.
    expect(all[5]!.lines[0]!.ledger).toBe('patient_advances');
    expect(all[7]!.lines[0]!.ledger).toBe('patient_advances');
    expect(total(bill, 'debitMinor')).toBe(118000);
  });

  it('writes a CSV journal and Tally XML with the organization’s ledger names', () => {
    const v = billVoucher({
      number: 'B1',
      date: '2026-12-01',
      kind: 'opd',
      totalMinor: 118000,
      taxMinor: 18000,
      payerMinor: 0,
      patient: 'Asha, "R"',
    });
    const csv = toCsv([v], { opd_sales: 'Consultation income' }).split('\r\n');
    expect(csv[0]).toBe('Date,Voucher type,Voucher number,Ledger,Debit,Credit,Narration');
    expect(csv[1]).toBe('2026-12-01,Sales,B1,Patient receivables,1180.00,,"Bill B1 · Asha, ""R"""');
    expect(csv[2]).toContain(',Consultation income,,1000.00,');
    const xml = toTallyXml([v], {}, 'Lake & Co');
    expect(xml).toContain('<SVCURRENTCOMPANY>Lake &amp; Co</SVCURRENTCOMPANY>');
    expect(xml).toContain('<VOUCHER VCHTYPE="Sales" ACTION="Create">');
    expect(xml).toContain('<DATE>20261201</DATE>');
    // Debit: deemed positive with a negative amount; credit: not, with a positive amount.
    expect(xml).toMatch(
      /<LEDGERNAME>Patient receivables<\/LEDGERNAME>\n<ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE>\n<AMOUNT>-1180\.00<\/AMOUNT>/,
    );
    expect(xml).toMatch(
      /<LEDGERNAME>Output GST<\/LEDGERNAME>\n<ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE>\n<AMOUNT>180\.00<\/AMOUNT>/,
    );
  });

  it('writes the bulk-payment CSV for the bank (P16-8)', () => {
    expect(
      bankCsv([
        {
          name: 'Ravi Kumar',
          account: '001234567890',
          ifsc: 'HDFC0001234',
          amountMinor: 2512350,
          reference: 'SALARY 2026-12',
        },
      ]),
    ).toBe(
      'Beneficiary name,Account number,IFSC,Amount,Reference\r\nRavi Kumar,001234567890,HDFC0001234,25123.50,SALARY 2026-12\r\n',
    );
  });
});

describe('CSV cells never carry a live spreadsheet formula', () => {
  it('prefixes formula-like text and quotes what needs quoting', () => {
    expect(csvCell('=HYPERLINK("http://x","click")')).toBe('"\'=HYPERLINK(""http://x"",""click"")"');
    expect(csvCell('+91 98000')).toBe("'+91 98000");
    expect(csvCell('-cmd')).toBe("'-cmd");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('Kavya Reddy')).toBe('Kavya Reddy');
    expect(csvCell('30000.00')).toBe('30000.00');
    expect(csvCell('a,b')).toBe('"a,b"');
  });

  it('neutralises a hostile payee name in a bank file', () => {
    const file = bankCsv([
      {
        name: '=cmd|"/c calc"!A1',
        account: '001122334455',
        ifsc: 'HDFC0001234',
        amountMinor: 100,
        reference: 'X',
      },
    ]);
    expect(file.split('\r\n')[1]).toBe(`"'=cmd|""/c calc""!A1",001122334455,HDFC0001234,1.00,X`);
  });
});
