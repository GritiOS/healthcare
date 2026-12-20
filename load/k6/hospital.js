// Load test for a 300-bed hospital (R16-60). Run load/seed.ts first, then:
//   k6 run -e SCALE=1 -e DURATION=5m load/k6/hospital.js
// SCALE=1 is the peak-hour model in docs/performance/LOAD_TEST_RESULTS.md (about 17 requests a second); SCALE=2 is
// twice that. Budgets: 95% of reads under 500 ms and of writes under 1 s, fewer than 1% failed requests.
import http from 'k6/http';
import { check, fail } from 'k6';

const seed = JSON.parse(open('../.seed.json'));
const API = __ENV.API_URL || seed.api;
const SCALE = Number(__ENV.SCALE || 1);
const DURATION = __ENV.DURATION || '5m';
const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

const rate = (perSecond) => ({
  executor: 'constant-arrival-rate',
  rate: Math.max(1, Math.round(perSecond * SCALE * 10)),
  timeUnit: '10s',
  duration: DURATION,
  preAllocatedVUs: 10,
  maxVUs: 100,
});

export const options = {
  scenarios: {
    registration_search: { ...rate(3), exec: 'registrationSearch' },
    registration_new: { ...rate(0.2), exec: 'registrationNew' },
    appointments_day: { ...rate(1), exec: 'appointmentsDay' },
    visits: { ...rate(0.5), exec: 'visits' },
    billing: { ...rate(0.3), exec: 'billing' },
    pharmacy_lookup: { ...rate(2), exec: 'pharmacyLookup' },
    pharmacy_sale: { ...rate(0.3), exec: 'pharmacySale' },
    lab_worklist: { ...rate(1), exec: 'labWorklist' },
    lab_orders: { ...rate(0.2), exec: 'labOrders' },
    records: { ...rate(3), exec: 'records' },
    signin: { ...rate(0.2), exec: 'signin' },
  },
  thresholds: {
    'http_req_duration{kind:read}': ['p(95)<500'],
    'http_req_duration{kind:write}': ['p(95)<1000'],
    http_req_failed: ['rate<0.01'],
    checks: ['rate>0.99'],
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

function signIn(email) {
  const login = http.post(`${API}/api/v1/auth/login`, JSON.stringify({ email, password: seed.password }), {
    headers: { 'Content-Type': 'application/json' },
    tags: { kind: 'write', name: 'POST /auth/login' },
  });
  if (login.status !== 200 || login.json('status') !== 'authenticated')
    fail(`sign-in ${email}: ${login.status}`);
  const identity = login.json('accessToken');
  const places = http.get(`${API}/api/v1/auth/workplaces`, {
    headers: { Authorization: `Bearer ${identity}` },
    tags: { kind: 'read', name: 'GET /auth/workplaces' },
  });
  const tenantId = places.json('data').find((w) => w.kind === 'tenant').tenantId;
  const place = http.post(`${API}/api/v1/auth/workplace`, JSON.stringify({ kind: 'tenant', tenantId }), {
    headers: { Authorization: `Bearer ${identity}`, 'Content-Type': 'application/json' },
    tags: { kind: 'write', name: 'POST /auth/workplace' },
  });
  return place.json('accessToken');
}

export function setup() {
  const signed = seed.staff.map((s) => ({ doctor: s.doctor, token: signIn(s.email) }));
  return {
    tokens: signed.filter((s) => !s.doctor).map((s) => s.token),
    doctors: signed.filter((s) => s.doctor).map((s) => s.token),
  };
}

const pick = (list) => list[Math.floor(Math.random() * list.length)];
function client(data, doctor = false) {
  const headers = {
    Authorization: `Bearer ${pick(doctor ? data.doctors : data.tokens)}`,
    'Content-Type': 'application/json',
  };
  const ok = (res, name) => check(res, { [`${name} ok`]: (r) => r.status >= 200 && r.status < 300 });
  return {
    get(path, name) {
      const res = http.get(`${API}${path}`, { headers, tags: { kind: 'read', name } });
      ok(res, name);
      return res;
    },
    post(path, body, name, kind = 'write') {
      const res = http.post(`${API}${path}`, JSON.stringify(body), { headers, tags: { kind, name } });
      ok(res, name);
      return res;
    },
  };
}

function newVisit(api) {
  return api.post(
    '/api/v1/visits/direct',
    { branchId: seed.branchId, patientId: pick(seed.patientIds) },
    'POST /visits/direct',
  );
}

export function registrationSearch(data) {
  const n = String(Math.floor(Math.random() * seed.patientIds.length)).padStart(4, '0');
  client(data).post(
    '/api/v1/patients/search',
    { query: `Load Patient ${n}` },
    'POST /patients/search',
    'read',
  );
}

export function registrationNew(data) {
  client(data).post(
    '/api/v1/patients',
    {
      branchId: seed.branchId,
      name: `Walk In ${Date.now() % 1e6}`,
      sex: 'female',
      ageYears: 40,
      confirmNotDuplicate: true,
    },
    'POST /patients',
  );
}

export function appointmentsDay(data) {
  const api = client(data);
  api.get(`/api/v1/schedule/day?branchId=${seed.branchId}&date=${today}`, 'GET /schedule/day');
  api.get(`/api/v1/queue?branchId=${seed.branchId}`, 'GET /queue');
}

export function visits(data) {
  const api = client(data);
  const visit = newVisit(api);
  if (visit.status !== 201) return;
  api.post(
    `/api/v1/visits/${visit.json('id')}/charges`,
    { serviceId: seed.serviceId },
    'POST /visits/:id/charges',
  );
  api.get(`/api/v1/visits/${visit.json('id')}`, 'GET /visits/:id');
}

export function billing(data) {
  const api = client(data);
  const visit = newVisit(api);
  if (visit.status !== 201) return;
  const id = visit.json('id');
  api.post(`/api/v1/visits/${id}/charges`, { serviceId: seed.serviceId }, 'POST /visits/:id/charges');
  const bill = api.post(`/api/v1/visits/${id}/bills`, {}, 'POST /visits/:id/bills');
  if (bill.status !== 201) return;
  api.post(
    `/api/v1/bills/${bill.json('id')}/payments`,
    { amountMinor: bill.json('totalMinor'), mode: 'cash' },
    'POST /bills/:id/payments',
  );
}

export function pharmacyLookup(data) {
  client(data).get(`/api/v1/stores/${seed.storeId}/barcode?code=${seed.barcode}`, 'GET /stores/:id/barcode');
}

export function pharmacySale(data) {
  client(data).post(
    '/api/v1/pharmacy/sales',
    {
      storeId: seed.storeId,
      customer: { name: 'Counter customer' },
      lines: [{ medicineId: seed.medicineId, quantity: 2 }],
    },
    'POST /pharmacy/sales',
  );
}

export function labWorklist(data) {
  client(data).get(`/api/v1/lab/worklist?branchId=${seed.branchId}`, 'GET /lab/worklist');
}

export function labOrders(data) {
  const visit = newVisit(client(data));
  const api = client(data, true);
  if (visit.status !== 201) return;
  api.post(
    `/api/v1/visits/${visit.json('id')}/orders`,
    { items: [{ serviceId: seed.labServiceId }] },
    'POST /visits/:id/orders',
  );
}

export function records(data) {
  client(data).get(`/api/v1/patients/${pick(seed.patientIds)}`, 'GET /patients/:id');
}

export function signin() {
  signIn(pick(seed.staff).email);
}
