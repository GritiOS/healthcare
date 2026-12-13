import { expect, Page, test } from '@playwright/test';
import { apiSession, linkFromMail, PASSWORD, signIn } from '../helpers';

/**
 * Phase 15B AC-B8: OT set-up on screen → a surgeon requests a surgery from the visit → the theatre is booked → the
 * start is refused until consent and the mandatory checklist item are done → times, a signed operation note and an
 * anaesthesia record → consumables and an implant from the OT store → completion posts the OT charges → the day's
 * OT list shows it completed.
 */
const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const run = Date.now().toString(36);
const ownerEmail = `ot.${run}@example.test`;
const DOCTOR = 'Dr. Arjun Menon';
const PATIENT = 'Lakshmi Nair';
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
const card = (page: Page, title: string) =>
  page.locator('section', { has: page.getByRole('heading', { name: title, exact: true }) });
/** A datetime-local value in Asia/Kolkata, minutes from now. */
const kolkata = (minutes: number) =>
  new Date(Date.now() + 330 * 60_000 + minutes * 60_000).toISOString().slice(0, 16);
const kolkataDay = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

test.use({ timezoneId: 'Asia/Kolkata' });

test.describe.serial('Phase 15B: operation theatre', () => {
  test('set-up → request → booking → checklist gate → surgery → notes → consumables → charges', async ({
    page,
  }) => {
    test.setTimeout(360_000);
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('hospital');
    await page.getByLabel('Clinic or hospital name').fill(`Menon Hospital ${run}`);
    await page.getByLabel('Your name').fill(DOCTOR);
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000152');
    await page.getByLabel('Address').fill('4 Temple Road');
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

    // Masters, stock and the patient's visit through the API (screens tested in earlier phases). The owner holds
    // every permission and plays surgeon, OT staff and pharmacist; the role split is covered by integration tests.
    const api = await apiSession(ownerEmail, secret);
    const branchId = (await api.get<{ data: { id: string }[] }>('/api/v1/branches')).data[0]!.id;
    const dept = await api.send<{ id: string }>('POST', '/api/v1/departments', {
      branchId,
      code: 'SUR',
      name: 'General Surgery',
    });
    const me = await api.get<{ version: number }>(`/api/v1/users/${api.membershipId}`);
    await api.send('PATCH', `/api/v1/users/${api.membershipId}`, { isPrescriber: true }, me.version);
    await api.send('PUT', `/api/v1/doctors/${api.membershipId}/profile`, {
      registrationCouncil: 'Travancore-Cochin Medical Council',
      registrationNumber: `TC15B${run}`,
      departmentIds: [dept.id],
    });
    const cat = await api.send<{ id: string }>('POST', '/api/v1/masters/service-categories', {
      code: 'OT',
      name: 'Operation theatre',
    });
    const service = (code: string, name: string, kind: string) =>
      api.send<{ id: string }>('POST', '/api/v1/masters/services', { code, name, kind, categoryId: cat.id });
    const procedure = await service('LAPCHOLE', 'Laparoscopic cholecystectomy', 'procedure');
    const theatreFee = await service('OT-MAJOR', 'Major OT charge', 'other');
    const gaFee = await service('GA', 'General anaesthesia charge', 'other');
    for (const [serviceId, amountMinor] of [
      [procedure.id, 3000000],
      [theatreFee.id, 800000],
      [gaFee.id, 500000],
    ] as const)
      await api.send('POST', '/api/v1/tariffs', { serviceId, scopeType: 'organization', amountMinor });
    const gst = await api.send<{ id: string }>('POST', '/api/v1/masters/tax-codes', {
      code: 'GST12',
      name: 'GST 12%',
      rateBp: 1200,
      sacHsn: '9018',
    });
    const item = (genericName: string) =>
      api.send<{ id: string }>('POST', '/api/v1/masters/medicines', {
        genericName,
        dosageForm: 'other',
        schedule: 'none',
        taxCodeId: gst.id,
      });
    const suture = await item('Polyglactin suture 2-0');
    const clip = await item('Titanium ligation clip cartridge');
    const store = await api.send<{ id: string }>('POST', '/api/v1/stores', {
      branchId,
      code: 'OTS',
      name: 'OT store',
    });
    const vendor = await api.send<{ id: string }>('POST', '/api/v1/vendors', {
      code: 'SURG',
      name: 'Surgicals Ltd',
    });
    const expiry = `${new Date().getUTCFullYear() + 2}-12-31`;
    await api.send('POST', '/api/v1/goods-receipts', {
      storeId: store.id,
      vendorId: vendor.id,
      vendorInvoiceNo: `INV-${run}`,
      vendorInvoiceDate: kolkataDay(),
      lines: [
        {
          medicineId: suture.id,
          batchNo: 'SU-01',
          expiryDate: expiry,
          quantity: 20,
          rateMinor: 20000,
          taxRateBp: 1200,
          mrpMinor: 35000,
        },
        {
          medicineId: clip.id,
          batchNo: 'CL-01',
          expiryDate: expiry,
          quantity: 5,
          rateMinor: 150000,
          taxRateBp: 1200,
          mrpMinor: 250000,
        },
      ],
    });
    const patient = await api.send<{ id: string }>('POST', '/api/v1/patients', {
      branchId,
      name: PATIENT,
      sex: 'female',
      ageYears: 48,
    });
    const visit = await api.send<{ id: string }>('POST', '/api/v1/visits/direct', {
      branchId,
      patientId: patient.id,
      departmentId: dept.id,
    });

    // OT set-up on screen: a theatre with its charge, an anaesthesia type and the checklist.
    await nav(page, 'OT set-up');
    await page.getByRole('button', { name: 'Add theatre' }).click();
    let dialog = page.getByRole('dialog', { name: 'Add theatre' });
    await dialog.getByLabel('Code').fill('OT1');
    await dialog.getByLabel('Name').fill('Theatre 1');
    await dialog
      .getByLabel('Theatre charge (posted at completion)')
      .selectOption({ label: 'Major OT charge (OT-MAJOR)' });
    await dialog.getByRole('button', { name: 'Add theatre' }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: 'Add type' }).click();
    dialog = page.getByRole('dialog', { name: 'Add anaesthesia type' });
    await dialog.getByLabel('Code').fill('GA');
    await dialog.getByLabel('Name').fill('General anaesthesia');
    await dialog
      .getByLabel('Anaesthesia charge proposed at completion')
      .selectOption({ label: 'General anaesthesia charge (GA)' });
    await dialog.getByRole('button', { name: 'Add type' }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: 'Add item' }).click();
    dialog = page.getByRole('dialog', { name: 'Add checklist item' });
    await dialog.getByLabel('Item').fill('Surgical site marked');
    await dialog.getByLabel('Order').fill('1');
    await dialog.getByRole('button', { name: 'Add item' }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: 'Add item' }).click();
    dialog = page.getByRole('dialog', { name: 'Add checklist item' });
    await dialog.getByLabel('Item').fill('Blood arranged');
    await dialog.getByLabel('Order').fill('2');
    await dialog.getByLabel('Mandatory before the surgery starts').uncheck();
    await dialog.getByRole('button', { name: 'Add item' }).click();
    await expect(dialog).toBeHidden();
    await expect(card(page, 'Pre-operative checklist').getByRole('cell', { name: 'Optional' })).toBeVisible();
    await capture(page, '1-ot-setup');

    // The surgeon requests the surgery from the visit.
    await page.goto(`${WEB}/visits/${visit.id}`);
    const surgeries = card(page, 'Surgeries');
    await surgeries.getByRole('button', { name: 'Request surgery' }).click();
    dialog = page.getByRole('dialog', { name: 'Request surgery' });
    await dialog
      .getByLabel('Procedure', { exact: true })
      .selectOption({ label: 'Laparoscopic cholecystectomy (LAPCHOLE)' });
    await dialog.getByLabel('Planned minutes').fill('90');
    await expect(dialog.getByLabel('Surgeon')).toHaveValue(api.membershipId);
    await dialog.getByLabel('Anaesthesia').selectOption({ label: 'General anaesthesia' });
    await dialog.getByLabel('Notes').fill('Symptomatic gall stones');
    await dialog.getByRole('button', { name: 'Request' }).click();
    await expect(dialog).toBeHidden();
    await expect(surgeries.getByText('Requested')).toBeVisible();
    await capture(page, '2-request');
    await surgeries.getByRole('link', { name: /\/OT\// }).click();
    await expect(page.getByRole('heading', { name: /^Surgery .*\/OT\// })).toBeVisible();

    // Booking.
    await page.getByRole('button', { name: 'Book theatre' }).click();
    dialog = page.getByRole('dialog', { name: 'Book theatre' });
    await dialog.getByLabel('Theatre').selectOption({ label: 'Theatre 1' });
    await dialog.getByLabel('Start (90 minutes planned)').fill(kolkata(30));
    await dialog.getByRole('button', { name: 'Book' }).click();
    await expect(dialog).toBeHidden();
    await expect(card(page, 'Surgery').getByText('Booked')).toBeVisible();

    // The start is refused until consent and the mandatory item are done (OT-01); the optional item is not needed.
    await page.getByRole('button', { name: 'Start surgery' }).click();
    await expect(page.getByText(/cannot start before consent/)).toBeVisible();
    const checklist = card(page, 'Pre-operative checklist');
    await checklist.getByRole('button', { name: 'Record consent' }).click();
    dialog = page.getByRole('dialog', { name: 'Record consent' });
    await dialog.getByLabel('Note').fill('High-risk consent signed by the patient');
    await dialog.getByRole('button', { name: 'Record consent' }).click();
    await expect(dialog).toBeHidden();
    await checklist.getByRole('button', { name: 'Mark Surgical site marked done' }).click();
    await expect(checklist.getByText(/Done .* by/)).toBeVisible();
    await capture(page, '3-checklist');
    await page.getByRole('button', { name: 'Start surgery' }).click();
    await expect(card(page, 'Surgery').getByText('In theatre')).toBeVisible();

    // Times.
    const times = card(page, 'Times');
    for (const [label, minutes] of [
      ['In theatre', -95],
      ['Anaesthesia start', -90],
      ['Incision', -80],
      ['Closure', -15],
      ['Out of theatre', -5],
    ] as const)
      await times.getByLabel(label, { exact: true }).fill(kolkata(minutes));
    await times.getByRole('button', { name: 'Save times' }).click();
    await expect(page.getByText('Times recorded')).toBeVisible();

    // Operation note (signed) and anaesthesia record (draft).
    const note = page.getByRole('region', { name: 'Operation note' });
    await note.getByRole('button', { name: 'Write' }).click();
    await note.getByLabel('Procedure performed').fill('Laparoscopic cholecystectomy, four ports');
    await note.getByLabel('Findings').fill('Distended gall bladder with multiple calculi');
    await note.getByLabel('Specimens').fill('Gall bladder sent for histopathology');
    await note.getByRole('button', { name: 'Sign' }).click();
    await expect(note.getByText('Signed · version 1')).toBeVisible();
    const record = page.getByRole('region', { name: 'Anaesthesia record' });
    await record.getByRole('button', { name: 'Write' }).click();
    await record.getByLabel('Technique').fill('General anaesthesia with endotracheal intubation');
    await record.getByRole('button', { name: 'Save draft' }).click();
    await expect(record.getByText('Draft')).toBeVisible();

    // Consumables and an implant-style item with its serial from the OT store.
    const supplies = card(page, 'Consumables and implants');
    await supplies.getByRole('button', { name: 'Issue from store' }).click();
    dialog = page.getByRole('dialog', { name: 'Issue consumables and implants' });
    await dialog.getByLabel('Item 1').selectOption(suture.id);
    await dialog.getByLabel('Quantity').fill('3');
    await dialog.getByRole('button', { name: 'Add item' }).click();
    await dialog.getByLabel('Item 2').selectOption(clip.id);
    await dialog.getByLabel('Implant').nth(1).check();
    await dialog.getByLabel('Serial number').fill('CLP-55821');
    await dialog.getByRole('button', { name: 'Issue' }).click();
    await expect(dialog).toBeHidden();
    await expect(supplies.getByText('Implant · serial CLP-55821')).toBeVisible();
    await capture(page, '4-surgery-running');

    // Completion posts the theatre, procedure and anaesthesia charges.
    await page.getByRole('button', { name: 'Complete surgery' }).click();
    dialog = page.getByRole('dialog', { name: 'Complete surgery' });
    await expect(dialog.getByLabel('Theatre: Major OT charge')).toBeChecked();
    await expect(dialog.getByLabel('Procedure: Laparoscopic cholecystectomy')).toBeChecked();
    await dialog.getByRole('button', { name: 'Complete and post charges' }).click();
    await expect(dialog).toBeHidden();
    await expect(card(page, 'Surgery').getByText('Completed')).toBeVisible();
    const charges = card(page, 'OT charges');
    await expect(charges.getByRole('cell', { name: '₹8,000.00' })).toBeVisible();
    await expect(charges.getByRole('cell', { name: '₹30,000.00' })).toBeVisible();
    await expect(charges.getByRole('cell', { name: '₹5,000.00' })).toBeVisible();
    await capture(page, '5-surgery-completed');

    // The day's OT list.
    await nav(page, 'Operation theatre');
    const list = card(page, 'OT list');
    await expect(list.getByRole('cell', { name: PATIENT, exact: false })).toBeVisible();
    await expect(list.getByText('Completed')).toBeVisible();
    await capture(page, '6-ot-list');
  });
});
