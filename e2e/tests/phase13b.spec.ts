import { expect, Page, test } from '@playwright/test';
import { apiSession, linkFromMail, PASSWORD, signIn } from '../helpers';

/**
 * Phase 13B AC-B7: the owner sets up a pharmacy store and a vendor and receives goods → the pharmacist dispenses a
 * signed prescription with a substitute for one line → collects payment → takes a return and pays the refund →
 * the stock report shows what is left.
 */
const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const run = Date.now().toString(36);
const ownerEmail = `rx.${run}@example.test`;
const pharmacistEmail = `pharm.${run}@example.test`;
const PATIENT = 'Meera Pillai';
const istDate = (days = 0) =>
  new Date(Date.now() + days * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();

test.use({ timezoneId: 'Asia/Kolkata' });

test.describe.serial('Phase 13B: pharmacy, stock and purchase', () => {
  test('goods receipt, dispensing with a substitute, payment, return, refund and stock report', async ({
    page,
    browser,
  }) => {
    test.setTimeout(300_000);
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('small_clinic');
    await page.getByLabel('Clinic or hospital name').fill(`Pillai Clinic ${run}`);
    await page.getByLabel('Your name').fill('Arun Menon');
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000132');
    await page.getByLabel('Address').fill('8 Market Road');
    await page.getByLabel('City').fill('Kochi');
    await page.getByLabel('State').fill('Kerala');
    await page.getByLabel('PIN code').fill('682001');
    await page.getByRole('button', { name: 'Start free trial' }).click();
    await expect(page.getByText(`Check ${ownerEmail}`)).toBeVisible();
    await page.goto(await linkFromMail(ownerEmail, '/accept-invitation'));
    await page.getByLabel('Choose a password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page).toHaveURL(/\/login/);
    const secret = await signIn(page, WEB, ownerEmail);

    // Set-up through the API (screens tested in Phases 06–11): the owner practises as the doctor, the
    // organization's medicines at GST 12%, a patient whose signed prescription names Crocin and Cetirizine,
    // and a pharmacist at the branch.
    const api = await apiSession(ownerEmail, secret);
    const me = await api.get<{ version: number }>(`/api/v1/users/${api.membershipId}`);
    await api.send('PATCH', `/api/v1/users/${api.membershipId}`, { isPrescriber: true }, me.version);
    await api.send('PUT', `/api/v1/doctors/${api.membershipId}/profile`, {
      registrationCouncil: 'Kerala State Medical Council',
      registrationNumber: `KL9${run}`,
    });
    const branchId = (await api.get<{ data: { id: string }[] }>('/api/v1/branches')).data[0]!.id;
    const days = [1, 2, 3, 4, 5, 6, 7];
    await api.send('PUT', `/api/v1/branches/${branchId}/hours`, {
      sessions: days.map((weekday) => ({ weekday, opensAt: '00:00', closesAt: '23:59' })),
    });
    await api.send('PUT', `/api/v1/doctors/${api.membershipId}/availability`, {
      rows: days.map((weekday) => ({
        branchId,
        weekday,
        startsAt: '00:00',
        endsAt: '23:45',
        slotMinutes: 15,
        validFrom: istDate(-1),
      })),
    });
    const gst = await api.send<{ id: string }>('POST', '/api/v1/masters/tax-codes', {
      code: 'GST12',
      name: 'GST 12%',
      rateBp: 1200,
      sacHsn: '3004',
    });
    const medicine = (genericName: string, brandName: string) =>
      api.send<{ id: string }>('POST', '/api/v1/masters/medicines', {
        genericName,
        brandName,
        dosageForm: 'tablet',
        strength: genericName === 'Paracetamol' ? '500 mg' : '10 mg',
        route: 'oral',
        taxCodeId: gst.id,
      });
    const crocin = await medicine('Paracetamol', 'Crocin');
    await medicine('Paracetamol', 'Dolo');
    const cetirizine = await medicine('Cetirizine', 'Cetzine');
    const patient = await api.send<{ id: string }>('POST', '/api/v1/patients', {
      branchId,
      name: PATIENT,
      sex: 'female',
      ageYears: 42,
      email: `patient.${run}@example.test`,
    });
    const token = await api.send<{ encounterId: string }>('POST', '/api/v1/queue/walk-in', {
      branchId,
      doctorId: api.membershipId,
      patientId: patient.id,
      reason: 'Fever',
    });
    const visit = await api.get<{ id: string; version: number }>(`/api/v1/visits/${token.encounterId}`);
    await api.send('POST', `/api/v1/visits/${visit.id}/start`, {}, visit.version);
    const draft = await api.send<{ id: string; version: number }>(
      'POST',
      `/api/v1/visits/${visit.id}/documents`,
      {
        kind: 'prescription',
        content: {
          items: [
            { medicineId: crocin.id, genericName: 'Paracetamol', dose: '1 tablet', quantity: '10 tablets' },
            { medicineId: cetirizine.id, genericName: 'Cetirizine', dose: '1 tablet', quantity: '5' },
          ],
        },
      },
    );
    await api.send('POST', `/api/v1/clinical-documents/${draft.id}/sign`, {}, draft.version);
    const roles = await api.get<{ data: { id: string; key: string }[] }>('/api/v1/roles');
    await api.send('POST', '/api/v1/users/invitations', {
      email: pharmacistEmail,
      name: 'Divya Thomas',
      roles: [
        {
          roleId: roles.data.find((r) => r.key === 'pharmacist')!.id,
          scopeType: 'branch',
          scopeId: branchId,
        },
      ],
    });

    // The owner adds the store and a vendor.
    await page.reload();
    await nav(page, 'Pharmacy setup');
    await page.getByLabel('Store code').fill('MAIN-PH');
    await page.getByLabel('Store name').fill('Main pharmacy');
    await page.getByRole('button', { name: 'Add store' }).click();
    await expect(page.getByRole('cell', { name: 'Main pharmacy' })).toBeVisible();
    await page.getByRole('button', { name: 'Add vendor' }).click();
    const vendorForm = page.getByRole('dialog', { name: 'Add vendor' });
    await vendorForm.getByLabel('Vendor code').fill('CITY');
    await vendorForm.getByLabel('Name', { exact: true }).fill('City Pharma Distributors');
    await vendorForm.getByLabel('GSTIN (optional)').fill('32ABCDE1234F1Z5');
    await vendorForm.getByRole('button', { name: 'Save vendor' }).click();
    await expect(vendorForm).toBeHidden();
    await expect(page.getByRole('cell', { name: 'City Pharma Distributors' })).toBeVisible();
    await capture(page, '1-setup');

    // Goods receipt without a PO: Dolo (no Crocin in stock) and Cetzine, rate before tax and MRP tax included.
    await nav(page, 'Purchasing');
    await page.getByRole('button', { name: 'Receive without PO' }).click();
    const grn = page.getByRole('dialog', { name: 'Goods receipt' });
    await grn
      .getByLabel('Vendor', { exact: true })
      .selectOption({ label: 'City Pharma Distributors (CITY)' });
    await grn.getByLabel('Vendor invoice number').fill(`INV-${run}`);
    await grn.getByRole('button', { name: 'Add line' }).click();
    const lines = [
      { med: /^Dolo \(Paracetamol\)/, batch: 'DL24A', qty: '50', rate: '1.20', mrp: '2.00' },
      { med: /^Cetzine \(Cetirizine\)/, batch: 'CZ24B', qty: '20', rate: '1.80', mrp: '3.00' },
    ];
    for (const [i, l] of lines.entries()) {
      const n = i + 1;
      const option = await grn
        .getByLabel(`Medicine ${n}`)
        .locator('option')
        .filter({ hasText: l.med })
        .getAttribute('value');
      await grn.getByLabel(`Medicine ${n}`).selectOption(option!);
      await grn.getByLabel(`Batch ${n}`).fill(l.batch);
      await grn.getByLabel(`Expiry ${n}`).fill(istDate(400));
      await grn.getByLabel(`Units ${n}`).fill(l.qty);
      await grn.getByLabel(`Rate ₹ ${n}`).fill(l.rate);
      await grn.getByLabel(`MRP ₹ ${n}`).fill(l.mrp);
    }
    await capture(page, '2-goods-receipt');
    await grn.getByRole('button', { name: 'Post goods receipt' }).click();
    await expect(grn).toBeHidden();
    await expect(page.getByText(`INV-${run}`)).toBeVisible();
    await nav(page, 'Stock');
    await expect(page.getByRole('row', { name: /Dolo.*50/ })).toBeVisible();

    // The pharmacist dispenses: Dolo for Crocin (substitute with a reason) and Cetzine as prescribed.
    const pharmContext = await browser.newContext({ timezoneId: 'Asia/Kolkata' });
    const ph = await pharmContext.newPage();
    await ph.goto(await linkFromMail(pharmacistEmail, '/accept-invitation'));
    await ph.getByLabel('Choose a password').fill(PASSWORD);
    await ph.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(ph).toHaveURL(/\/login/);
    await signIn(ph, WEB, pharmacistEmail);
    await nav(ph, 'Pharmacy');
    const queueRow = ph.getByRole('row', { name: new RegExp(PATIENT) });
    await expect(queueRow).toContainText('2 of 2 to dispense');
    await queueRow.getByRole('button', { name: 'Dispense' }).click();
    const dispense = ph.getByRole('dialog', { name: 'Dispense prescription' });
    await expect(dispense.getByText('In stock 0')).toBeVisible();
    const dolo = await dispense
      .getByLabel('Medicine for line 1')
      .locator('option')
      .filter({ hasText: /^Dolo/ })
      .getAttribute('value');
    await dispense.getByLabel('Medicine for line 1').selectOption(dolo!);
    await expect(dispense.getByLabel('Units for line 1')).toHaveValue('10');
    await dispense
      .getByLabel('Reason for the substitute on line 1')
      .fill('Crocin out of stock; same generic');
    await expect(dispense.getByLabel('Units for line 2')).toHaveValue('5');
    await capture(ph, '3-dispense');
    await dispense.getByRole('button', { name: 'Dispense and bill' }).click();

    // 10 × ₹2 + 5 × ₹3 = ₹35, tax included; the payment dialog opens on the new bill.
    const pay = ph.getByRole('dialog', { name: 'Collect payment' });
    await expect(pay.getByLabel('Amount (₹)')).toHaveValue('35.00');
    await pay.getByRole('button', { name: 'Record payment' }).click();
    await expect(pay).toBeHidden();
    const sale = ph.getByRole('row', { name: new RegExp(PATIENT) }).filter({ hasText: '₹35.00' });
    await expect(sale.getByText('Paid')).toBeVisible();
    await expect(ph.getByText('No signed prescriptions waiting')).toBeVisible();
    await capture(ph, '4-sold');

    // Two Cetzine come back unopened: they return to the batch and ₹6 is refunded.
    await sale.getByRole('button', { name: 'Return' }).click();
    const ret = ph.getByRole('dialog', { name: 'Customer return' });
    await ret.getByLabel('Return units 2').fill('2');
    await ret.getByLabel('Reason').fill('Patient had tablets at home');
    await ret.getByRole('button', { name: 'Take return' }).click();
    await expect(ret).toBeHidden();
    await expect(sale.getByText('Refund due ₹6.00')).toBeVisible();
    await sale.getByRole('button', { name: 'Refund' }).click();
    const refund = ph.getByRole('dialog', { name: 'Refund' });
    await expect(refund.getByLabel('Amount (₹)')).toHaveValue('6.00');
    await refund.getByLabel('Reason').fill('Returned medicines');
    await refund.getByRole('button', { name: 'Pay refund' }).click();
    await expect(refund).toBeHidden();
    await expect(sale.getByText('Refund due')).toBeHidden();
    await capture(ph, '5-returned');

    // The stock report: Dolo 40 left, Cetzine 20 − 5 + 2 = 17; the batch ledger shows the movements.
    await nav(page, 'Stock reports');
    const report = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: /Stock/ }) })
      .last();
    await expect(report.getByRole('row', { name: /Dolo.*DL24A.*40/ })).toBeVisible();
    await expect(report.getByRole('row', { name: /Cetzine.*CZ24B.*17/ })).toBeVisible();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download CSV' }).click();
    expect((await download).suggestedFilename()).toMatch(/^stock-\d{4}-\d{2}-\d{2}\.csv$/);
    await capture(page, '6-stock-report');
    await nav(page, 'Stock');
    await page
      .getByRole('row', { name: /Cetzine/ })
      .getByRole('button', { name: 'Batches' })
      .click();
    await page.getByRole('dialog').getByRole('button', { name: 'Ledger' }).click();
    const ledger = page.getByRole('dialog', { name: 'Batch ledger' });
    await expect(ledger.getByRole('row', { name: /Receipt.*\+20.*20/ })).toBeVisible();
    await expect(ledger.getByRole('row', { name: /Sale.*-5.*15/ })).toBeVisible();
    await expect(ledger.getByRole('row', { name: /Customer return.*\+2.*17/ })).toBeVisible();
    await capture(page, '7-ledger');
    await pharmContext.close();
  });
});
