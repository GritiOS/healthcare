// Onboarding video: the doctor's OPD day in the demo hospital (docs/DEMO_ACCOUNTS.md).
// Needs the local demo running (pnpm local:setup, then pnpm local:start), then:
//   node e2e/onboarding/doctor.mjs            → docs/onboarding/doctor.mp4 (needs ffmpeg; else the .webm)
// Synthetic data only: it adds a made-up patient and a few list entries to the demo hospital each run.
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT_DIR = join(ROOT, 'docs', 'onboarding');
const WEB = process.env.WEB_URL ?? 'http://localhost:5173';
const API = process.env.API_URL ?? 'http://localhost:3000';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Demo@Hospital2026';
const DOCTOR = 'doctor@demo.test';
const OWNER = 'owner@demo.test';
// Made-up patients; each run uses the first one not already in today's queue.
const PATIENTS = ['Arjun Menon', 'Priya Raman', 'Suresh Kumar', 'Anitha Joseph', 'Rahul Das', 'Meera Iyer'];
let PATIENT = PATIENTS[0];

// ------------------------------------------------------------------------------------------ API set-up
async function session(email) {
  const call = async (method, path, body, token) => {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(json)}`);
    return json;
  };
  const login = await call('POST', '/api/v1/auth/login', { email, password: PASSWORD });
  if (login.status !== 'authenticated') throw new Error(`${email}: ${login.status}`);
  const places = await call('GET', '/api/v1/auth/workplaces', undefined, login.accessToken);
  const place = places.data.find((w) => w.kind === 'tenant');
  const { accessToken } = await call(
    'POST',
    '/api/v1/auth/workplace',
    { kind: 'tenant', tenantId: place.tenantId },
    login.accessToken,
  );
  return {
    membershipId: place.membershipId,
    get: (path) => call('GET', path, undefined, accessToken),
    send: (method, path, body) => call(method, path, body, accessToken),
  };
}

/** The demo hospital's own lists for the scene; found again on later runs. */
async function findOrCreate(api, resource, search, body) {
  const list = await api.get(`/api/v1/masters/${resource}?search=${encodeURIComponent(search)}`);
  return list.data[0] ?? (await api.send('POST', `/api/v1/masters/${resource}`, body));
}

async function prepare() {
  const owner = await session(OWNER);
  const doctor = await session(DOCTOR);
  const branchId = (await owner.get('/api/v1/branches')).data[0].id;
  await findOrCreate(owner, 'diagnosis-terms', 'Acute pharyngitis', { display: 'Acute pharyngitis' });
  await findOrCreate(owner, 'medicines', 'Paracetamol', {
    genericName: 'Paracetamol',
    dosageForm: 'tablet',
    strength: '500 mg',
    route: 'oral',
  });
  let lab = (await owner.get('/api/v1/masters/service-categories?search=Laboratory')).data[0];
  lab ??= await owner.send('POST', '/api/v1/masters/service-categories', { code: 'LAB', name: 'Laboratory' });
  const cbc = await findOrCreate(owner, 'services', 'Complete blood count', {
    code: 'CBC',
    name: 'Complete blood count',
    kind: 'lab',
    categoryId: lab.id,
  });
  const tariffs = await owner.get(`/api/v1/tariffs?serviceId=${cbc.id}`).catch(() => ({ data: [] }));
  if (!tariffs.data?.length)
    await owner.send('POST', '/api/v1/tariffs', {
      serviceId: cbc.id,
      scopeType: 'organization',
      amountMinor: 40000,
    });
  for (const name of PATIENTS) {
    const found = await owner.send('POST', '/api/v1/patients/search', { query: name, by: 'name' });
    const patient =
      found.data.find((p) => p.name === name) ??
      (await owner.send('POST', '/api/v1/patients', {
        branchId,
        name,
        sex: name === 'Priya Raman' || name === 'Anitha Joseph' || name === 'Meera Iyer' ? 'female' : 'male',
        ageYears: 34,
        confirmNotDuplicate: true,
      }));
    try {
      await owner.send('POST', '/api/v1/queue/walk-in', {
        branchId,
        doctorId: doctor.membershipId,
        patientId: patient.id,
        reason: 'Sore throat and fever for two days',
      });
      PATIENT = name;
      return;
    } catch (e) {
      if (!String(e.message).includes('already_in_queue')) throw e;
    }
  }
  throw new Error("Every demo patient is already in today's queue: run again tomorrow.");
}

// ------------------------------------------------------------------------------------------ recording
const CAPTION_CSS = `position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:2147483647;
  max-width:80%;padding:14px 24px;border-radius:12px;background:rgba(15,23,42,.88);color:#fff;
  font:600 20px/1.4 system-ui,sans-serif;text-align:center;box-shadow:0 8px 24px rgba(0,0,0,.25);`;

/** Shows a step caption over the app and leaves time to read it. */
async function caption(page, text, ms = 2600) {
  await page.evaluate(
    ([t, css]) => {
      let el = document.getElementById('onboarding-caption');
      if (!el) {
        el = document.createElement('div');
        el.id = 'onboarding-caption';
        el.style.cssText = css;
        document.body.appendChild(el);
      }
      el.textContent = t;
    },
    [text, CAPTION_CSS],
  );
  await page.waitForTimeout(ms);
}

async function titleCard(page, title, subtitle, ms = 3500) {
  await page.setContent(`<body style="margin:0;height:100vh;display:grid;place-items:center;
    background:linear-gradient(135deg,#0f766e,#0f172a);font-family:system-ui,sans-serif;color:#fff">
    <div style="text-align:center"><div style="font-size:18px;letter-spacing:.2em;opacity:.8">HOSPITAL PLATFORM</div>
    <h1 style="font-size:52px;margin:16px 0">${title}</h1><p style="font-size:24px;opacity:.9">${subtitle}</p></div></body>`);
  await page.waitForTimeout(ms);
}

const type = (locator, text) => locator.pressSequentially(text, { delay: 35 });

async function record() {
  const tmp = join(OUT_DIR, '.recording');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const browser = await chromium.launch({ slowMo: 120 });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: tmp, size: { width: 1440, height: 900 } },
    timezoneId: 'Asia/Kolkata',
  });
  const page = await context.newPage();
  try {
    await titleCard(page, 'Doctor onboarding', 'Your outpatient day, from sign-in to a completed visit');

    // 1. Sign in.
    await page.goto(`${WEB}/login`);
    await caption(page, '1 · Sign in with the email and password from your invitation');
    await type(page.getByLabel('Email'), DOCTOR);
    await type(page.getByLabel('Password'), PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('heading', { name: /Welcome/ }).waitFor();
    await caption(page, 'Your home page shows only what a doctor needs');

    // 2. Worklist.
    await page.getByRole('link', { name: 'My patients', exact: true }).first().click();
    const row = page.getByRole('row', { name: new RegExp(PATIENT) }).last();
    await row.waitFor();
    await caption(page, '2 · My patients: today’s queue with the reason for each visit');
    await row.getByRole('button', { name: 'Start' }).click();
    await caption(page, 'Start calls the patient in', 1800);
    await row.getByRole('link', { name: 'Open' }).click();

    // 3. Vitals.
    const vitals = page.locator('section', { has: page.getByRole('heading', { name: 'Vitals' }) });
    await vitals.waitFor();
    await caption(page, '3 · The visit page: everything about this consultation in one place');
    await vitals.getByRole('button', { name: 'Record vitals' }).click();
    const vd = page.getByRole('dialog', { name: 'Record vitals' });
    await caption(page, 'Record vitals (often done by the nurse before you see the patient)', 2000);
    await type(vd.getByLabel('Temperature (°C)'), '38.4');
    await type(vd.getByLabel('Pulse (/min)'), '96');
    await type(vd.getByLabel('BP systolic (mmHg)'), '124');
    await type(vd.getByLabel('BP diastolic (mmHg)'), '80');
    await type(vd.getByLabel('SpO₂ (%)'), '98');
    await vd.getByRole('button', { name: 'Save vitals' }).click();
    await vd.waitFor({ state: 'hidden' });
    await caption(page, 'Values outside the hospital’s ranges are flagged');

    // 4. Consultation note.
    const start = page.getByRole('button', { name: 'Start consultation' });
    if (await start.isVisible().catch(() => false)) await start.click();
    const note = page.locator('section', { has: page.getByRole('heading', { name: 'Consultation note' }) });
    await note.scrollIntoViewIfNeeded();
    await caption(page, '4 · Write the consultation note');
    await note.getByRole('button', { name: 'Write note' }).click();
    await note.getByRole('button', { name: 'Add complaint' }).click();
    await type(note.getByLabel('Complaint 1'), 'Sore throat');
    await type(note.getByLabel('Duration'), '2 days');
    await type(note.getByLabel('History of present illness'), 'Fever and painful swallowing since two days.');
    await type(note.getByLabel('Examination'), 'Congested pharynx, tonsils not enlarged.');
    await type(note.getByLabel('Assessment'), 'Acute pharyngitis');
    await type(note.getByLabel('Plan'), 'Symptomatic treatment; blood count.');
    await note.getByRole('button', { name: 'Save draft' }).click();
    await note.getByRole('button', { name: 'Sign' }).click();
    await caption(page, 'Signing locks the note; later changes are amendments with a reason');

    // 5. Diagnosis.
    const dx = page.locator('section', {
      has: page.getByRole('heading', { name: 'Diagnosis', exact: true }),
    });
    await dx.scrollIntoViewIfNeeded();
    await caption(page, '5 · Add the diagnosis from the hospital’s list', 2000);
    await dx.getByRole('button', { name: 'Add diagnosis' }).click();
    const from = dx.getByLabel('From', { exact: true });
    if (!(await from.isVisible().catch(() => false)))
      await dx.getByRole('button', { name: 'Add diagnosis' }).click();
    await dx.getByLabel('From', { exact: true }).selectOption('term');
    await dx.getByLabel('Term').selectOption({ label: 'Acute pharyngitis' });
    await dx.getByLabel('Certainty').selectOption('confirmed');
    await dx.getByRole('button', { name: 'Sign' }).click();
    await dx.getByText('Signed', { exact: true }).waitFor();

    // 6. Prescription.
    const rx = page.locator('section', {
      has: page.getByRole('heading', { name: 'Prescription', exact: true }),
    });
    await rx.scrollIntoViewIfNeeded();
    await caption(page, '6 · Write the prescription', 2000);
    await rx.getByRole('button', { name: 'Write prescription' }).click();
    await rx.getByRole('button', { name: 'Add medicine' }).click();
    const med = rx.getByLabel('From the medicine list').first();
    const paracetamol = await med.locator('option', { hasText: 'Paracetamol' }).first().getAttribute('value');
    await med.selectOption(paracetamol);
    await rx.getByLabel('Frequency').first().fill('');
    await type(rx.getByLabel('Frequency').first(), '1-0-1');
    await rx.getByLabel('Duration').first().fill('');
    await type(rx.getByLabel('Duration').first(), '3');
    await type(rx.getByLabel('Advice'), 'Warm saline gargles. Plenty of fluids.');
    await rx.getByRole('button', { name: 'Save draft' }).click();
    await rx.getByRole('button', { name: 'Sign' }).click();
    await rx.getByText(/Prescription .*\/RX\//).waitFor();
    await caption(page, 'Signed and numbered: print it as a PDF or email it to the patient');

    // 7. Investigation.
    const inv = page.locator('section', {
      has: page.getByRole('heading', { name: 'Investigations and procedures' }),
    });
    await inv.scrollIntoViewIfNeeded();
    await caption(page, '7 · Order tests: they go to the laboratory and onto the bill', 2000);
    await inv.getByRole('button', { name: 'Order' }).click();
    const order = page.getByRole('dialog', { name: 'Order investigations or procedures' });
    await order.getByLabel('Service').selectOption({ label: 'Complete blood count (Lab)' });
    await order.getByLabel('Priority').selectOption('routine');
    await type(order.getByLabel('Clinical note'), 'Fever for two days');
    await order.getByRole('button', { name: 'Place orders' }).click();
    await order.waitFor({ state: 'hidden' });
    await caption(page, 'The lab sees the order at once; you are alerted to critical results');

    // 8. Complete.
    await caption(page, '8 · Complete the visit (follow-up and advice optional)', 2000);
    await page.getByRole('button', { name: 'Complete visit' }).click();
    const complete = page.getByRole('dialog', { name: 'Complete the visit' });
    await complete.getByRole('button', { name: 'Complete visit' }).click();
    await complete.waitFor({ state: 'hidden' });

    // 9. Patient record.
    await page.getByRole('link', { name: PATIENT }).first().click();
    await caption(page, '9 · The patient’s record keeps every visit, prescription and result', 2400);
    await page.getByRole('tab', { name: 'Timeline' }).click();
    await caption(page, 'You’re ready. Next: the nurse, reception and pharmacy flows', 3200);
  } finally {
    await context.close();
    await browser.close();
  }
  const webm = readdirSync(tmp).find((f) => f.endsWith('.webm'));
  mkdirSync(OUT_DIR, { recursive: true });
  try {
    execFileSync('ffmpeg', [
      '-y',
      '-loglevel',
      'error',
      '-i',
      join(tmp, webm),
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-crf',
      '28',
      '-preset',
      'slow',
      '-movflags',
      '+faststart',
      join(OUT_DIR, 'doctor.mp4'),
    ]);
    console.log(`Saved ${join(OUT_DIR, 'doctor.mp4')}`);
  } catch {
    renameSync(join(tmp, webm), join(OUT_DIR, 'doctor.webm'));
    console.log(`ffmpeg not found: saved ${join(OUT_DIR, 'doctor.webm')}`);
  }
  rmSync(tmp, { recursive: true, force: true });
}

await prepare();
await record();
