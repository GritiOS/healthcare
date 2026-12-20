/* eslint-disable no-console */
/**
 * Load-test set-up (R16-60): a fresh organization signed up through the API, with services, a lab test, a medicine in
 * stock, patients and staff users, written to load/.seed.json for load/k6/hospital.js.
 *
 *   API_URL=http://localhost:3000 MAILPIT_URL=http://localhost:8025 npx tsx load/seed.ts
 *
 * Reads invitation emails from Mailpit, so it runs where mail goes to Mailpit (local, CI, a staging copy); never
 * against production. Environment: LOAD_STAFF (20), LOAD_PATIENTS (200), LOAD_PASSWORD.
 */
import { writeFileSync } from 'node:fs';

const API = process.env.API_URL ?? 'http://localhost:3000';
const MAILPIT = process.env.MAILPIT_URL ?? 'http://localhost:8025';
const STAFF = Number(process.env.LOAD_STAFF ?? 20);
const PATIENTS = Number(process.env.LOAD_PATIENTS ?? 200);
const PASSWORD = process.env.LOAD_PASSWORD ?? 'load test password 2026';
const run = Date.now().toString(36);

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  token?: string,
  version?: number,
): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(version === undefined ? {} : { 'If-Match': `"${version}"` }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as T;
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(json)}`);
  return json;
}

async function inviteToken(to: string): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const search = (await (
      await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`)
    ).json()) as { messages?: { ID: string }[] };
    for (const m of search.messages ?? []) {
      const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${m.ID}`)).json()) as { Text: string };
      const match = /accept-invitation\?token=([A-Za-z0-9_-]+)/.exec(msg.Text);
      if (match) return match[1]!;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`No invitation email for ${to}`);
}

/** Accepts the invitation, signs in and opens the organization's workplace. */
async function join(email: string): Promise<{ token: string; membershipId: string }> {
  await call('POST', '/api/v1/auth/invitations/accept', {
    token: await inviteToken(email),
    password: PASSWORD,
  });
  const step = await call<{ status: string; accessToken: string }>('POST', '/api/v1/auth/login', {
    email,
    password: PASSWORD,
  });
  if (step.status !== 'authenticated')
    throw new Error(`${email}: ${step.status} (MFA must be off for load users)`);
  const places = await call<{ data: { kind: string; tenantId: string; membershipId: string }[] }>(
    'GET',
    '/api/v1/auth/workplaces',
    undefined,
    step.accessToken,
  );
  const place = places.data.find((w) => w.kind === 'tenant')!;
  const { accessToken } = await call<{ accessToken: string }>(
    'POST',
    '/api/v1/auth/workplace',
    { kind: 'tenant', tenantId: place.tenantId },
    step.accessToken,
  );
  return { token: accessToken, membershipId: place.membershipId };
}

async function main() {
  const ownerEmail = `load.owner.${run}@example.test`;
  await call('POST', '/api/v1/signup', {
    customerCategory: 'hospital',
    organizationName: `Load Test Hospital ${run}`,
    contactPhone: '+919800000300',
    city: 'Pune',
    state: 'Maharashtra',
    postalCode: '411001',
    addressLine1: '300 Bed Road',
    ownerName: 'Load Test Owner',
    ownerEmail,
  });
  const { token: owner, membershipId: ownerMembership } = await join(ownerEmail);
  const as = <T>(method: string, path: string, body?: unknown, version?: number) =>
    call<T>(method, path, body, owner, version);

  const branchId = (await as<{ data: { id: string }[] }>('GET', '/api/v1/branches')).data[0]!.id;
  const meUser = await as<{ version: number }>('GET', `/api/v1/users/${ownerMembership}`);
  await as('PATCH', `/api/v1/users/${ownerMembership}`, { isPrescriber: true }, meUser.version);

  const gst = await as<{ id: string }>('POST', '/api/v1/masters/tax-codes', {
    code: 'GST18',
    name: 'GST 18',
    rateBp: 1800,
    sacHsn: '999311',
  });
  const cat = await as<{ id: string }>('POST', '/api/v1/masters/service-categories', {
    code: 'PROC',
    name: 'Procedures',
  });
  const service = await as<{ id: string }>('POST', '/api/v1/masters/services', {
    code: 'DRESS',
    name: 'Dressing',
    kind: 'procedure',
    categoryId: cat.id,
    taxCodeId: gst.id,
  });
  await as('POST', '/api/v1/tariffs', {
    serviceId: service.id,
    scopeType: 'organization',
    amountMinor: 50000,
  });
  const labCat = await as<{ id: string }>('POST', '/api/v1/masters/service-categories', {
    code: 'INV',
    name: 'Investigations',
  });
  const cbc = await as<{ id: string }>('POST', '/api/v1/masters/services', {
    code: 'CBC',
    name: 'Blood count',
    kind: 'lab',
    categoryId: labCat.id,
  });
  await as('POST', '/api/v1/tariffs', { serviceId: cbc.id, scopeType: 'organization', amountMinor: 35000 });
  const def = await as<{ id: string; version: number }>(
    'POST',
    `/api/v1/services/${cbc.id}/investigation-definitions`,
    {},
  );
  const saved = await as<{ id: string; version: number }>(
    'PUT',
    `/api/v1/investigation-definitions/${def.id}`,
    {
      definition: {
        kind: 'lab',
        sampleType: 'Blood',
        parameters: [
          { code: 'HB', name: 'Haemoglobin', type: 'numeric', unit: 'g/dL', ranges: [{ low: 12, high: 16 }] },
        ],
      },
    },
    def.version,
  );
  await as('POST', `/api/v1/investigation-definitions/${saved.id}/publish`, {}, saved.version);

  const store = await as<{ id: string }>('POST', '/api/v1/stores', {
    branchId,
    code: 'MAIN-PH',
    name: 'Main pharmacy',
  });
  const vendor = await as<{ id: string }>('POST', '/api/v1/vendors', { code: 'LOADV', name: 'Load Vendor' });
  const gst12 = await as<{ id: string }>('POST', '/api/v1/masters/tax-codes', {
    code: 'GST12',
    name: 'GST 12',
    rateBp: 1200,
    sacHsn: '3004',
  });
  const barcode = `890${run.padStart(10, '0').slice(-10)}`;
  const medicine = await as<{ id: string }>('POST', '/api/v1/masters/medicines', {
    genericName: 'Paracetamol',
    dosageForm: 'tablet',
    strength: '500 mg',
    route: 'oral',
    taxCodeId: gst12.id,
    barcode,
  });
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  await as('POST', '/api/v1/goods-receipts', {
    storeId: store.id,
    vendorId: vendor.id,
    vendorInvoiceNo: 'LOAD-1',
    vendorInvoiceDate: today,
    lines: [
      {
        medicineId: medicine.id,
        batchNo: 'LOAD01',
        expiryDate: `${Number(today.slice(0, 4)) + 2}${today.slice(4)}`,
        quantity: 100_000,
        rateMinor: 100,
        taxRateBp: 1200,
        mrpMinor: 200,
      },
    ],
  });

  const patientIds: string[] = [];
  for (let i = 0; i < PATIENTS; i++) {
    const p = await as<{ id: string }>('POST', '/api/v1/patients', {
      branchId,
      name: `Load Patient ${String(i).padStart(4, '0')}`,
      sex: i % 2 ? 'female' : 'male',
      ageYears: 20 + (i % 60),
      mobile: `+9198${String(10_000_000 + i).slice(-8)}`,
      // Synthetic names are alike on purpose; the duplicate warning is confirmed as staff would (PT-03).
      confirmNotDuplicate: true,
    });
    patientIds.push(p.id);
  }

  const roles = (await as<{ data: { id: string; key: string }[] }>('GET', '/api/v1/roles')).data;
  const roleId = (key: string) => roles.find((r) => r.key === key)!.id;
  // A few doctors (the trial plan limits doctors) and front-desk, billing, pharmacy and laboratory staff.
  const DOCTORS = Math.min(4, STAFF);
  const staff: { email: string; doctor: boolean }[] = [];
  for (let i = 0; i < STAFF; i++) {
    const email = `load.staff${i}.${run}@example.test`;
    const doctor = i < DOCTORS;
    const keys = doctor
      ? ['doctor', 'lab_technician']
      : ['receptionist', 'billing_executive', 'pharmacist', 'lab_technician'];
    await as('POST', '/api/v1/users/invitations', {
      email,
      name: `Load Staff ${i}`,
      isPrescriber: doctor,
      roles: keys.map((key) => ({ roleId: roleId(key), scopeType: 'branch', scopeId: branchId })),
    });
    await join(email);
    staff.push({ email, doctor });
  }

  const seed = {
    api: API,
    password: PASSWORD,
    staff,
    branchId,
    storeId: store.id,
    serviceId: service.id,
    labServiceId: cbc.id,
    medicineId: medicine.id,
    barcode,
    patientIds,
  };
  writeFileSync(new URL('./.seed.json', import.meta.url), JSON.stringify(seed, null, 2));
  console.log(`Seeded ${PATIENTS} patients and ${STAFF} staff in ${run}: load/.seed.json`);
}

main().catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});
