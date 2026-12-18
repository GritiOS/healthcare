import { expect, Page, test } from '@playwright/test';
import { apiSession, grantOverride, linkFromMail, PASSWORD, signIn } from '../helpers';

/**
 * Phase 15D AC-D8: HR set-up on screen → an employee without a login, with a licence and a pay structure → the
 * owner as an employee → a week's roster → attendance imported from a biometric CSV → leave entered and approved →
 * a payroll run worked out with loss of pay, the payslip and its PDF opened, the run approved → the owner's own
 * payslip under My HR → My HR in a plan without HR.
 */
const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const run = Date.now().toString(36);
const ownerEmail = `hr.${run}@example.test`;
const OWNER = 'Dr. Meera Nair';
const NURSE = 'Anitha Joseph';
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
const card = (page: Page, title: string) =>
  page.locator('section', { has: page.getByRole('heading', { name: title, exact: true }) });
const inr = (minor: number) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 }).format(
    minor / 100,
  );
const MONTHS = 'January February March April May June July August September October November December'.split(
  ' ',
);

// Everything happens in the month that has just ended (India time): payroll is run for a month that is over.
const ist = new Date(Date.now() + 330 * 60_000);
const prev =
  ist.getUTCMonth() === 0
    ? { year: ist.getUTCFullYear() - 1, month: 12 }
    : { year: ist.getUTCFullYear(), month: ist.getUTCMonth() };
const PERIOD = `${MONTHS[prev.month - 1]} ${prev.year}`;
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const first = new Date(Date.UTC(prev.year, prev.month - 1, 1));
const daysInMonth = new Date(Date.UTC(prev.year, prev.month, 0)).getUTCDate();
// The first full week of the month, Monday to Sunday.
const week = Array.from({ length: 7 }, (_, i) =>
  ymd(new Date(Date.UTC(prev.year, prev.month - 1, 1 + ((8 - first.getUTCDay()) % 7) + i))),
);
const [mon, tue, wed, thu, fri, sat] = week as [string, string, string, string, string, string];
const inDays = (n: number) => ymd(new Date(Date.now() + 330 * 60_000 + n * 86_400_000));

test.use({ timezoneId: 'Asia/Kolkata' });

test.describe.serial('Phase 15D: HR', () => {
  test('set-up → employee → roster → attendance import → leave → payroll → payslip → My HR', async ({
    page,
  }) => {
    test.setTimeout(360_000);
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('hospital');
    await page.getByLabel('Clinic or hospital name').fill(`Nair Hospital ${run}`);
    await page.getByLabel('Your name').fill(OWNER);
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000154');
    await page.getByLabel('Address').fill('4 Temple Road');
    await page.getByLabel('City').fill('Kottayam');
    await page.getByLabel('State').fill('Kerala');
    await page.getByLabel('PIN code').fill('686001');
    await page.getByRole('button', { name: 'Start free trial' }).click();
    await expect(page.getByText(`Check ${ownerEmail}`)).toBeVisible();
    await page.goto(await linkFromMail(ownerEmail, '/accept-invitation'));
    await page.getByLabel('Choose a password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page).toHaveURL(/\/login/);
    const secret = await signIn(page, WEB, ownerEmail);

    // A nursing department through the API (screens tested in Phase 06). The owner holds every permission,
    // payroll approval included; the role split is covered by the permission templates.
    const api = await apiSession(ownerEmail, secret);
    const branchId = (await api.get<{ data: { id: string }[] }>('/api/v1/branches')).data[0]!.id;
    await api.send('POST', '/api/v1/departments', { branchId, code: 'NUR', name: 'Nursing' });
    await page.reload();

    // HR set-up: a shift, a leave type and three pay components (no statutory rule is built in).
    await nav(page, 'HR set-up');
    await card(page, 'Shifts').getByRole('button', { name: 'Add shift' }).click();
    const shift = page.getByRole('dialog', { name: 'Add a shift' });
    await shift.getByLabel('Shift code').fill('GEN');
    await shift.getByLabel('Shift name').fill('General');
    await shift.getByLabel('Starts at').fill('09:00');
    await shift.getByLabel('Ends at', { exact: true }).fill('17:00');
    await shift.getByRole('button', { name: 'Save' }).click();
    await expect(shift).toBeHidden();
    await expect(card(page, 'Shifts').getByRole('cell', { name: 'General', exact: true })).toBeVisible();

    await card(page, 'Leave types').getByRole('button', { name: 'Add leave type' }).click();
    const leaveType = page.getByRole('dialog', { name: 'Add a leave type' });
    await leaveType.getByLabel('Leave code').fill('CL');
    await leaveType.getByLabel('Leave name').fill('Casual leave');
    await leaveType.getByLabel('Days a year').fill('12');
    await leaveType.getByRole('button', { name: 'Save' }).click();
    await expect(leaveType).toBeHidden();

    const components = card(page, 'Pay components');
    for (const c of [
      { code: 'BASIC', name: 'Basic pay', kind: 'Earning', calc: 'Fixed monthly amount' },
      { code: 'HRA', name: 'House rent allowance', kind: 'Earning', of: 'Basic pay (BASIC)' },
      { code: 'WELFARE', name: 'Staff welfare', kind: 'Deduction', calc: 'Fixed monthly amount', flat: true },
    ]) {
      await components.getByRole('button', { name: 'Add pay component' }).click();
      const dialog = page.getByRole('dialog', { name: 'Add a pay component' });
      await dialog.getByLabel('Component code').fill(c.code);
      await dialog.getByLabel('Component name').fill(c.name);
      await dialog.getByLabel('Kind').selectOption({ label: c.kind });
      if (c.of) {
        await dialog.getByLabel('Calculation').selectOption({ label: 'Percentage of other components' });
        await dialog.getByLabel(c.of).check();
      }
      if (c.flat) await dialog.getByLabel('Reduced for loss-of-pay days').uncheck();
      await dialog.getByRole('button', { name: 'Save' }).click();
      await expect(dialog).toBeHidden();
      await expect(components.getByRole('cell', { name: c.name, exact: true })).toBeVisible();
    }
    await expect(components.getByRole('cell', { name: 'Percentage of BASIC' })).toBeVisible();
    await capture(page, '1-hr-setup');

    // A staff nurse without a login, and the owner (a staff user) as an employee.
    await nav(page, 'Employees');
    await page.getByRole('button', { name: 'Add employee' }).click();
    let form = page.getByRole('dialog', { name: 'Add an employee' });
    await form.getByLabel('Full name').fill(NURSE);
    await form.getByLabel('Phone', { exact: true }).fill('+919800000254');
    await form.getByLabel('Designation').fill('Staff Nurse');
    await form.getByLabel('Department (optional)').selectOption({ label: 'Nursing' });
    await form.getByLabel('Joined on').fill(ymd(first));
    await form.getByLabel('Bank account number').fill('123456789012');
    await form.getByLabel('IFSC').fill('SBIN0001234');
    await form.getByLabel('Bank name').fill('State Bank of India');
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form).toBeHidden();
    await page.getByRole('button', { name: 'Add employee' }).click();
    form = page.getByRole('dialog', { name: 'Add an employee' });
    await form.getByLabel('Staff user with a login').check();
    await form.getByLabel('Staff user', { exact: true }).selectOption({ label: `${OWNER} · ${ownerEmail}` });
    await form.getByLabel('Designation').fill('Medical Superintendent');
    await form.getByLabel('Joined on').fill(ymd(first));
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form).toBeHidden();
    const staff = card(page, 'Staff');
    await expect(staff.getByRole('link', { name: OWNER })).toBeVisible();
    await expect(staff.getByText('No login')).toBeVisible();

    // The nurse's registration (expiring soon) and pay: basic pay, HRA at 40 % of it and a flat welfare deduction.
    await staff.getByRole('link', { name: NURSE }).click();
    await expect(page.getByRole('heading', { name: new RegExp(`^${NURSE} · EMP`) })).toBeVisible();
    await card(page, 'Registrations and licences').getByRole('button', { name: 'Add' }).click();
    const credential = page.getByRole('dialog', { name: `Add a registration or licence: ${NURSE}` });
    await credential.getByLabel('Title').fill('Nursing registration');
    await credential.getByLabel('Number').fill('KNMC 52831');
    await credential.getByLabel('Issued by').fill('Kerala Nurses and Midwives Council');
    await credential.getByLabel('Expires on').fill(inDays(20));
    await credential.getByRole('button', { name: 'Save' }).click();
    await expect(credential).toBeHidden();
    await expect(card(page, 'Registrations and licences').getByText('Expiring soon')).toBeVisible();
    await card(page, 'Pay structure').getByRole('button', { name: 'Set pay' }).click();
    const pay = page.getByRole('dialog', { name: `Pay of ${NURSE}` });
    await pay.getByLabel('Basic pay (₹ a month)').fill('30000');
    await pay.getByLabel('House rent allowance (%)').fill('40');
    await pay.getByLabel('Staff welfare (₹ a month)').fill('200');
    await pay.getByRole('button', { name: 'Save pay' }).click();
    await expect(pay).toBeHidden();
    await expect(card(page, 'Pay structure').getByText(`net ${inr(4180000)}`)).toBeVisible();
    await capture(page, '2-employee');

    // The owner's pay through the API (the same screen as above).
    const people = (
      await api.get<{ data: { id: string; number: string; name: string }[] }>(
        `/api/v1/employees?branchId=${branchId}`,
      )
    ).data;
    const nurse = people.find((p) => p.name === NURSE)!;
    const owner = people.find((p) => p.name === OWNER)!;
    const comps = (await api.get<{ data: { id: string; code: string }[] }>('/api/v1/pay-components')).data;
    const comp = (code: string) => comps.find((c) => c.code === code)!.id;
    await api.send('PUT', `/api/v1/employees/${owner.id}/pay`, {
      lines: [
        { componentId: comp('BASIC'), amountMinor: 8_000_000 },
        { componentId: comp('HRA'), rateBp: 4000 },
        { componentId: comp('WELFARE'), amountMinor: 20_000 },
      ],
    });

    // The first full week of the month: the general shift Monday to Saturday, Sunday off.
    await nav(page, 'Rosters');
    await page.getByLabel('Week starting').fill(mon);
    await page.getByLabel('Fill empty days with').selectOption({ label: 'GEN · General (09:00–17:00)' });
    await page.getByRole('button', { name: 'Fill (Sundays as weekly off)' }).click();
    await page.getByRole('button', { name: 'Save roster (14)' }).click();
    await expect(page.getByText('Roster saved: 14 days planned, 0 cleared.')).toBeVisible();
    await expect(page.getByLabel(new RegExp(`^${NURSE}, Sun`))).toHaveValue('off');
    await capture(page, '3-roster');

    // The biometric export for that week: late on Tuesday, absent on Wednesday, a half day on Friday and overtime
    // on Saturday. Thursday is left for leave.
    await nav(page, 'Attendance');
    await page.getByRole('tab', { name: 'Import' }).click();
    await page
      .getByLabel('Rows to import')
      .fill(
        [
          'employee,date,status,in,out',
          `${nurse.number},${mon},P,09:02,17:45`,
          `${nurse.number},${tue},P,09:25,17:00`,
          `${nurse.number},${wed},A,,`,
          `${nurse.number},${fri},HD,09:00,13:00`,
          `${nurse.number},${sat},P,09:00,18:30`,
        ].join('\n'),
      );
    await page.getByRole('button', { name: 'Import 5 rows' }).click();
    await expect(page.getByText('Attendance imported: 5 new and 0 replaced entries.')).toBeVisible();
    await page.getByRole('tab', { name: 'Day' }).click();
    await page.getByLabel('Date', { exact: true }).fill(tue);
    const nurseRow = page.getByRole('row', { name: new RegExp(NURSE) });
    await expect(nurseRow.getByText('Present')).toBeVisible();
    await expect(nurseRow.getByText('15 min')).toBeVisible();
    await expect(nurseRow.getByText('Imported')).toBeVisible();
    await page.getByLabel('Date', { exact: true }).blur();
    await capture(page, '4-attendance');

    // Casual leave for Thursday, entered from a paper form and approved.
    await nav(page, 'Leave');
    await page.getByRole('button', { name: 'Enter leave' }).click();
    const leave = page.getByRole('dialog', { name: 'Enter leave for an employee' });
    await leave.getByLabel('Employee').selectOption(nurse.id);
    await leave.getByLabel('Leave type').selectOption({ label: 'Casual leave' });
    await leave.getByLabel('From').fill(thu);
    await leave.getByLabel('To', { exact: true }).fill(thu);
    await expect(leave.getByText('Balance for')).toContainText('12 days');
    await leave.getByLabel('Reason').fill('Family function');
    await leave.getByRole('button', { name: 'Enter leave' }).click();
    await expect(leave).toBeHidden();
    const requests = card(page, 'Leave requests');
    await expect(requests.getByRole('cell', { name: 'Family function' })).toBeVisible();
    await requests.getByRole('button', { name: 'Approve' }).click();
    await expect(requests.getByRole('cell', { name: 'Family function' })).toBeHidden();
    await page.getByLabel('Requests').selectOption({ label: 'Approved' });
    await expect(requests.getByText('Approved', { exact: true })).toBeVisible();
    await capture(page, '5-leave');

    // Payroll for the month: 1½ days of loss of pay (Wednesday, half of Friday) reduce basic pay and HRA, not the
    // flat welfare deduction.
    await nav(page, 'Payroll');
    await page.getByRole('button', { name: 'New payroll run' }).click();
    const newRun = page.getByRole('dialog', { name: 'New payroll run' });
    await expect(newRun.getByLabel('Month')).toHaveValue(String(prev.month));
    await newRun.getByRole('button', { name: 'Work out payslips' }).click();
    await expect(page.getByRole('heading', { name: `Payroll for ${PERIOD}` })).toBeVisible();
    const basic = Math.round((3_000_000 * (daysInMonth - 1.5)) / daysInMonth);
    const nurseNet = basic + Math.round((basic * 4000) / 10_000) - 20_000;
    const slips = card(page, 'Payslips');
    const nurseSlip = slips.getByRole('row', { name: new RegExp(NURSE) });
    await expect(nurseSlip.getByText(`${daysInMonth - 1.5} of ${daysInMonth}`)).toBeVisible();
    await expect(nurseSlip.getByText('1.5 days')).toBeVisible();
    await expect(nurseSlip.getByText(inr(nurseNet))).toBeVisible();
    await page.getByRole('button', { name: `Payslip of ${NURSE}` }).click();
    const slip = page.getByRole('dialog', { name: `Payslip: ${NURSE}` });
    await expect(slip.getByText(`Net pay ${inr(nurseNet)}`)).toBeVisible();
    await expect(slip.getByText(/Statutory deductions .* are not computed/)).toBeVisible();
    await capture(page, '6-payslip');
    await page.keyboard.press('Escape');
    await expect(slip).toBeHidden();
    const popup = page.waitForEvent('popup');
    await page.getByRole('button', { name: `Payslip PDF of ${NURSE}` }).click();
    await (await popup).close();

    await page.getByRole('button', { name: 'Approve payroll' }).click();
    const approve = page.getByRole('dialog', { name: `Approve payroll for ${PERIOD}` });
    await approve.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(approve).toBeHidden();
    await expect(page.getByText('Approved', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve payroll' })).toBeHidden();
    await capture(page, '7-payroll-approved');

    // The owner sees their own payslip, now that the run is approved (HR-03).
    await nav(page, 'My HR');
    await expect(page.getByRole('heading', { name: 'My HR' })).toBeVisible();
    await card(page, 'My payslips')
      .getByRole('button', { name: `Payslip for ${PERIOD}` })
      .click();
    const mine = page.getByRole('dialog', { name: `My payslip for ${PERIOD}` });
    await expect(mine.getByText(`Net pay ${inr(8_000_000 + 3_200_000 - 20_000)}`)).toBeVisible();
    await capture(page, '8-my-hr');

    // A plan without HR: the menu entry stays for everyone, and the page says why it is empty.
    await page.keyboard.press('Escape');
    await grantOverride(api.tenantId, 'feature.module.hr', { enabled: false });
    await page.reload();
    await expect(page.getByText("HR is not part of your organization's subscription.")).toBeVisible();
  });
});
