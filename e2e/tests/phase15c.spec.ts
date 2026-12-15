import { expect, Page, test } from '@playwright/test';
import { apiSession, grantOverride, linkFromMail, PASSWORD, signIn } from '../helpers';

/**
 * Phase 15C AC-C9: a general item and two stores on screen → a purchase order approved and received → a ward indent
 * issued from the central store → a transfer received with a shortage → an asset breakdown reported and repaired →
 * the bed a patient left becomes a housekeeping task that is done → an ambulance trip started and completed.
 */
const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const run = Date.now().toString(36);
const ownerEmail = `stores.${run}@example.test`;
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
const card = (page: Page, title: string) =>
  page.locator('section', { has: page.getByRole('heading', { name: title, exact: true }) });
const GLOVES = 'Examination gloves (box)';

test.use({ timezoneId: 'Asia/Kolkata' });

test.describe.serial('Phase 15C: stores, assets and support services', () => {
  test('item → PO → receipt → indent → transfer → asset repair → bed cleaning → ambulance', async ({
    page,
  }) => {
    test.setTimeout(360_000);
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('hospital');
    await page.getByLabel('Clinic or hospital name').fill(`Varma Hospital ${run}`);
    await page.getByLabel('Your name').fill('Dr. Kiran Varma');
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000153');
    await page.getByLabel('Address').fill('9 Market Road');
    await page.getByLabel('City').fill('Thrissur');
    await page.getByLabel('State').fill('Kerala');
    await page.getByLabel('PIN code').fill('680001');
    await page.getByRole('button', { name: 'Start free trial' }).click();
    await expect(page.getByText(`Check ${ownerEmail}`)).toBeVisible();
    await page.goto(await linkFromMail(ownerEmail, '/accept-invitation'));
    await page.getByLabel('Choose a password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page).toHaveURL(/\/login/);
    const secret = await signIn(page, WEB, ownerEmail);

    // Department, ward, beds, a vendor, an admitted patient and an ambulance through the API (screens tested in
    // earlier phases). The owner holds every permission; the role split is covered by integration tests.
    const api = await apiSession(ownerEmail, secret);
    await grantOverride(api.tenantId, 'limit.beds', { limit: 20 });
    const branchId = (await api.get<{ data: { id: string }[] }>('/api/v1/branches')).data[0]!.id;
    const dept = await api.send<{ id: string }>('POST', '/api/v1/departments', {
      branchId,
      code: 'MED',
      name: 'General Medicine',
    });
    const me = await api.get<{ version: number }>(`/api/v1/users/${api.membershipId}`);
    await api.send('PATCH', `/api/v1/users/${api.membershipId}`, { isPrescriber: true }, me.version);
    await api.send('PUT', `/api/v1/doctors/${api.membershipId}/profile`, {
      registrationCouncil: 'Travancore-Cochin Medical Council',
      registrationNumber: `TC15C${run}`,
      departmentIds: [dept.id],
    });
    const cat = await api.send<{ id: string }>('POST', '/api/v1/masters/service-categories', {
      code: 'ROOM',
      name: 'Room charges',
    });
    const bedService = await api.send<{ id: string }>('POST', '/api/v1/masters/services', {
      code: 'GWBED',
      name: 'General ward bed (per day)',
      kind: 'bed',
      categoryId: cat.id,
    });
    await api.send('POST', '/api/v1/tariffs', {
      serviceId: bedService.id,
      scopeType: 'organization',
      amountMinor: 150000,
    });
    const bedCat = await api.send<{ id: string }>('POST', '/api/v1/bed-categories', {
      code: 'GEN',
      name: 'General ward',
      serviceId: bedService.id,
    });
    const ward = await api.send<{ id: string }>('POST', '/api/v1/wards', {
      branchId,
      departmentId: dept.id,
      code: 'MW',
      name: 'Medical Ward',
    });
    const beds: Record<string, string> = {};
    for (const code of ['MW-1', 'MW-2'])
      beds[code] = (
        await api.send<{ id: string }>('POST', '/api/v1/beds', {
          wardId: ward.id,
          code,
          categoryId: bedCat.id,
        })
      ).id;
    await api.send('POST', '/api/v1/vendors', { code: 'SURG', name: 'Kerala Surgicals' });
    const patient = await api.send<{ id: string }>('POST', '/api/v1/patients', {
      branchId,
      name: 'Joseph Mathew',
      sex: 'male',
      ageYears: 62,
    });
    const admission = await api.send<{ id: string; version: number }>('POST', '/api/v1/admissions', {
      branchId,
      patientId: patient.id,
      doctorId: api.membershipId,
      departmentId: dept.id,
      bedId: beds['MW-1'],
      consentObtained: true,
    });
    await api.send('POST', '/api/v1/assets', {
      branchId,
      name: 'Ambulance 1',
      kind: 'ambulance',
      registrationNo: 'KL08AB1234',
    });

    // A general item and the two stores on screen.
    await page.reload();
    await nav(page, 'General items');
    await page.getByRole('button', { name: 'Add item' }).click();
    const itemForm = page.getByRole('dialog', { name: 'Add a general item' });
    await itemForm.getByLabel('Code', { exact: true }).fill('GLV');
    await itemForm.getByLabel('Name', { exact: true }).fill('Examination gloves');
    await itemForm.getByLabel('Unit', { exact: true }).fill('box');
    await itemForm.getByRole('button', { name: 'Save' }).click();
    await expect(itemForm).toBeHidden();
    await expect(page.getByRole('cell', { name: 'Examination gloves' })).toBeVisible();

    await nav(page, 'Pharmacy setup');
    const stores = card(page, 'Stores');
    for (const s of [
      { code: 'CS', name: 'Main store', kind: 'Central store' },
      { code: 'MWS', name: 'Medical ward store', kind: 'Department store', dept: 'General Medicine' },
    ]) {
      await stores.getByLabel('Store code').fill(s.code);
      await stores.getByLabel('Store name').fill(s.name);
      await stores.getByLabel('Kind').selectOption({ label: s.kind });
      if (s.dept) await stores.getByLabel('Department').selectOption({ label: s.dept });
      await stores.getByRole('button', { name: 'Add store' }).click();
      await expect(stores.getByRole('cell', { name: s.name, exact: true })).toBeVisible();
    }
    await capture(page, '1-stores');

    // A purchase order for the gloves: submitted, approved (self-approval allowed by default) and received.
    await nav(page, 'Purchasing');
    await page.getByLabel('Store', { exact: true }).selectOption({ label: 'Main store (CS)' });
    await page.getByRole('button', { name: 'New purchase order' }).click();
    const po = page.getByRole('dialog', { name: 'New purchase order' });
    await po.getByLabel('Vendor', { exact: true }).selectOption({ label: 'Kerala Surgicals (SURG)' });
    const option = await po
      .getByLabel('Article 1')
      .locator('option')
      .filter({ hasText: GLOVES })
      .getAttribute('value');
    await po.getByLabel('Article 1').selectOption(option!);
    await po.getByLabel('Units 1').fill('40');
    await po.getByLabel('Rate ₹ 1').fill('250');
    await po.getByRole('button', { name: 'Save as draft' }).click();
    await expect(po).toBeHidden();
    const orders = card(page, 'Purchase orders');
    await orders.getByRole('button', { name: 'Submit' }).click();
    await orders.getByRole('button', { name: 'Approve' }).click();
    await orders.getByRole('button', { name: 'Receive' }).click();
    const grn = page.getByRole('dialog', { name: 'Goods receipt' });
    await grn.getByLabel('Vendor invoice number').fill(`KS-${run}`);
    await capture(page, '2-goods-receipt');
    await grn.getByRole('button', { name: 'Post goods receipt' }).click();
    await expect(grn).toBeHidden();
    await expect(orders.getByText('Closed')).toBeVisible();

    // The ward asks the central store for gloves; the store issues them.
    await nav(page, 'Indents');
    await page.getByRole('button', { name: 'My department' }).click();
    await page.getByLabel('Department', { exact: true }).selectOption({ label: 'General Medicine' });
    await page.getByRole('button', { name: 'New indent' }).click();
    const indent = page.getByRole('dialog', { name: 'New indent' });
    await indent.getByLabel('Store', { exact: true }).selectOption({ label: 'Main store (CS)' });
    await indent.getByLabel('Article 1').selectOption(option!);
    await indent.getByLabel('Units 1').fill('10');
    await indent.getByRole('button', { name: 'Send to the store' }).click();
    await expect(indent).toBeHidden();
    const mine = card(page, 'Indents of this department');
    await expect(mine.getByText('Submitted')).toBeVisible();
    await page.getByRole('button', { name: 'Store', exact: true }).click();
    await page.getByLabel('Store', { exact: true }).selectOption({ label: 'Main store (CS)' });
    const toStore = card(page, 'Indents to this store');
    await toStore.getByRole('button', { name: 'Issue' }).click();
    const issue = page.getByRole('dialog', { name: /^Issue against/ });
    await expect(issue.getByLabel('Issue 1')).toHaveValue('10');
    await capture(page, '3-indent-issue');
    await issue.getByRole('button', { name: 'Issue stock' }).click();
    await expect(issue).toBeHidden();
    await expect(toStore.getByRole('button', { name: 'Issue', exact: true })).toBeHidden();
    await page.getByRole('button', { name: 'My department' }).click();
    await expect(card(page, 'Indents of this department').getByText('Issued', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Store', exact: true }).click();

    // A transfer to the ward store, received one box short with a reason.
    await nav(page, 'Store transfers');
    await page.getByLabel('Store', { exact: true }).selectOption({ label: 'Main store (CS)' });
    await page.getByRole('button', { name: 'Send stock' }).click();
    const send = page.getByRole('dialog', { name: 'Send stock to another store' });
    await send.getByLabel('To store').selectOption({ label: 'Medical ward store (MWS)' });
    await send.getByLabel('Article 1').selectOption(option!);
    await send.getByLabel('Units 1').fill('5');
    await send.getByRole('button', { name: 'Dispatch' }).click();
    await expect(send).toBeHidden();
    await page.getByLabel('Store', { exact: true }).selectOption({ label: 'Medical ward store (MWS)' });
    await card(page, 'Transfers').getByRole('button', { name: 'Receive' }).click();
    const receive = page.getByRole('dialog', { name: /^Receive / });
    await receive.getByLabel('Received 1').fill('4');
    await receive.getByLabel('Reason for the shortage 1').fill('One box torn in transit');
    await capture(page, '4-transfer-receive');
    await receive.getByRole('button', { name: 'Receive into this store' }).click();
    await expect(receive).toBeHidden();
    await expect(card(page, 'Transfers').getByText(/^Received /)).toBeVisible();

    await nav(page, 'Stock');
    await page.getByLabel('Store', { exact: true }).selectOption({ label: 'Main store (CS)' });
    await expect(page.getByRole('row', { name: /Examination gloves.*25/ })).toBeVisible();

    // An asset: added, a breakdown reported out of service, and the repair recorded.
    await nav(page, 'Assets');
    await page.getByRole('button', { name: 'Add asset' }).click();
    const assetForm = page.getByRole('dialog', { name: 'Add an asset' });
    await assetForm.getByLabel('Name', { exact: true }).fill('Defibrillator');
    await assetForm.getByLabel('Department (optional)').selectOption({ label: 'General Medicine' });
    await assetForm.getByRole('button', { name: 'Save' }).click();
    await expect(assetForm).toBeHidden();
    await page.getByRole('link', { name: 'Defibrillator' }).click();
    await page.getByRole('button', { name: 'Report a breakdown' }).click();
    const ticket = page.getByRole('dialog', { name: /^Report a breakdown/ });
    await ticket.getByLabel('What is wrong').fill('Does not charge');
    await ticket.getByLabel('Out of service until repaired').check();
    await ticket.getByRole('button', { name: 'Report' }).click();
    await expect(ticket).toBeHidden();
    await expect(page.getByText('Under repair')).toBeVisible();
    await card(page, 'Breakdown tickets').getByRole('button', { name: 'Record repair' }).click();
    const work = page.getByRole('dialog', { name: 'Record work on Defibrillator' });
    await work.getByLabel('What was done').fill('Replaced the battery pack');
    await work.getByRole('button', { name: 'Save' }).click();
    await expect(work).toBeHidden();
    await expect(card(page, 'Work history').getByText('Replaced the battery pack')).toBeVisible();
    await expect(page.getByText('Under repair')).toBeHidden();
    await capture(page, '5-asset');

    // The patient moves to MW-2; MW-1 becomes a cleaning task that housekeeping finishes.
    await api.send(
      'POST',
      `/api/v1/admissions/${admission.id}/transfer-bed`,
      { bedId: beds['MW-2'], reason: 'Closer to the nursing station' },
      admission.version,
    );
    await nav(page, 'Housekeeping');
    const todo = card(page, 'To do');
    const task = todo.getByRole('row', { name: /Bed MW-1/ });
    await task.getByRole('button', { name: 'Start' }).click();
    await task.getByRole('button', { name: 'Done' }).click();
    await expect(todo.getByRole('row', { name: /Bed MW-1/ })).toBeHidden();
    await expect(card(page, 'Done on the day').getByText(/Bed MW-1/)).toBeVisible();
    await capture(page, '6-housekeeping');
    const bedsNow = await api.get<{ data: { code: string; status: string }[] }>(
      `/api/v1/beds?branchId=${branchId}`,
    );
    expect(bedsNow.data.find((b) => b.code === 'MW-1')?.status).toBe('available');

    // An ambulance trip: booked, started and completed.
    await nav(page, 'Ambulance');
    await page.getByRole('button', { name: 'Book a trip' }).click();
    const trip = page.getByRole('dialog', { name: 'Book an ambulance trip' });
    await trip.getByLabel('Ambulance').selectOption({ label: 'Ambulance 1 · KL08AB1234' });
    await trip.getByLabel('Pick up from').fill('12 Lake View, Thrissur');
    await trip.getByLabel('Drop at').fill('Varma Hospital');
    await trip.getByRole('button', { name: 'Book trip' }).click();
    await expect(trip).toBeHidden();
    const trips = card(page, 'Trips');
    await trips.getByRole('button', { name: 'Start' }).click();
    let odo = page.getByRole('dialog', { name: /^Start / });
    await odo.getByLabel('Odometer (km)').fill('1000');
    await odo.getByRole('button', { name: 'Start trip' }).click();
    await expect(odo).toBeHidden();
    await trips.getByRole('button', { name: 'Complete' }).click();
    odo = page.getByRole('dialog', { name: /^Complete / });
    await odo.getByLabel('Odometer (km)').fill('1012');
    await odo.getByRole('button', { name: 'Complete trip' }).click();
    await expect(odo).toBeHidden();
    await expect(trips.getByText('Completed')).toBeVisible();
    await capture(page, '7-ambulance');
  });
});
