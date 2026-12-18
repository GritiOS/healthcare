import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { HrJobs } from '../../src/modules/hr';
import { DatabaseService } from '../../src/platform/database';
import { PdfService } from '../../src/platform/pdf';
import { STATUTORY_NOTE } from '../../src/modules/hr/application/payroll.service';
import {
  addUser,
  Agent,
  createTestApp,
  ifMatch,
  registerTenant,
  RegisteredTenant,
  setLimit,
  tenantInput,
  TestApp,
  withAdmin,
} from '../helpers/app';

/**
 * Phase 15D acceptance (docs/phases/PHASE_15_HOSPITAL_OPERATIONS.md, AC-D1…AC-D7; rules HR-01…HR-03): employees with
 * and without a login, credentials and expiry alerts, shifts and rosters, attendance by hand and import, leave,
 * payroll with payslips, and permissions, isolation, entitlement and self-service. The browser test is
 * e2e/tests/phase15d.spec.ts (AC-D8). Open defects of PHASE_15D_REVIEW.md §4.2 are listed as to-dos at the end.
 */

let t: TestApp;
let tenant: RegisteredTenant;
let other: RegisteredTenant;
const api = () => t.tenant(tenant.id);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const m: Json = {};
let hr: { membershipId: string; email: string; agent: Agent };
let nurse: { membershipId: string; email: string; agent: Agent };
let head: Agent;
let reception: { membershipId: string; agent: Agent };

// Dates in India time. Attendance, leave and payroll happen in the month that has just ended.
const OFFSET = 330 * 60_000;
const ist = new Date(Date.now() + OFFSET);
const today = ist.toISOString().slice(0, 10);
const Y = ist.getUTCFullYear();
const shift = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const pad = (n: number) => String(n).padStart(2, '0');
const prev = ist.getUTCMonth() === 0 ? { year: Y - 1, month: 12 } : { year: Y, month: ist.getUTCMonth() };
const prev2 =
  prev.month === 1 ? { year: prev.year - 1, month: 12 } : { year: prev.year, month: prev.month - 1 };
const first = `${prev.year}-${pad(prev.month)}-01`;
const daysInMonth = new Date(Date.UTC(prev.year, prev.month, 0)).getUTCDate();
// The first full week of the month and the Monday after it.
const mon = shift(first, (8 - new Date(`${first}T00:00:00Z`).getUTCDay()) % 7);
const [tue, wed, thu, fri, sat, sun, nextMon] = [1, 2, 3, 4, 5, 6, 7].map((i) => shift(mon, i)) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
];
const leftOn = `${prev.year}-${pad(prev.month)}-10`;
// A branch holiday in the second week (Q-2), and the days around it.
const [week2Tue, holiday, week2Thu, week2Fri, week2Sat] = [1, 2, 3, 4, 5].map((i) => shift(nextMon, i)) as [
  string,
  string,
  string,
  string,
  string,
];
const dmy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

const word = () =>
  Array.from({ length: 6 }, (_, i) =>
    String.fromCharCode((i ? 97 : 65) + Math.floor(Math.random() * 26)),
  ).join('');

async function ok(res: { status: number; body: unknown }, status: number, what: string) {
  if (res.status !== status) throw new Error(`${what} ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as Json;
}
const create = async (as: Agent, path: string, body: Json = {}, status = 201) =>
  ok(await as.post(path).send(body), status, path);
const act = async (as: Agent, path: string, version: number, body: Json = {}, status = 200) =>
  ok(await as.post(path).set(ifMatch(version)).send(body), status, path);
const patch = async (as: Agent, path: string, version: number, body: Json, status = 200) =>
  ok(await as.patch(path).set(ifMatch(version)).send(body), status, path);
const get = async (as: Agent, path: string, query: Json = {}) =>
  ok(await as.get(path).query(query), 200, path);
const tx = <T>(fn: Parameters<DatabaseService['tenantTransaction']>[1]) =>
  t.app.get(DatabaseService).tenantTransaction(tenant.id, fn) as Promise<T>;

async function setting(key: string, value: unknown, scope: Json) {
  const current = await api().get('/api/v1/settings').query(scope);
  const existing = current.body.data?.find(
    (x: { key: string; source: string }) => x.key === key && x.source === scope.scopeType,
  );
  const req = api().put(`/api/v1/settings/${key}`);
  if (existing) req.set(ifMatch(existing.overrideVersion));
  await ok(await req.send({ ...scope, value }), 200, `setting ${key}`);
}
const employee = (body: Json, as: Agent = hr.agent) =>
  create(as, '/api/v1/employees', {
    branchId: tenant.branchId,
    employmentType: 'permanent',
    joinedOn: first,
    ...body,
  });
const slipOf = (detail: Json, employeeId: string) =>
  (detail.payslips as Json[]).find((p) => p.employee.id === employeeId)!;

beforeAll(async () => {
  t = await createTestApp();
  tenant = await registerTenant(t, tenantInput());
  other = await registerTenant(t, tenantInput());
  await setting('general.timeZone', 'Asia/Kolkata', { scopeType: 'branch', scopeId: tenant.branchId });
  m.nursing = await create(api(), '/api/v1/departments', {
    branchId: tenant.branchId,
    code: `NUR${word().toUpperCase()}`.slice(0, 12),
    name: 'Nursing',
  });
  m.pharmacy = await create(api(), '/api/v1/departments', {
    branchId: tenant.branchId,
    code: `PHA${word().toUpperCase()}`.slice(0, 12),
    name: 'Pharmacy',
  });
  const user = (roleKey: string, scopeType: 'organization' | 'branch' | 'department', scopeId?: string) =>
    addUser(t, tenant.id, [{ roleKey, scopeType, scopeId }]);
  hr = await user('hr_manager', 'organization');
  nurse = await user('nurse', 'department', m.nursing.id);
  head = (await user('department_head', 'department', m.nursing.id)).agent;
  reception = await user('receptionist', 'branch', tenant.branchId);
  await create(api(), `/api/v1/branches/${tenant.branchId}/holidays`, {
    date: holiday,
    name: 'Local festival',
  });
});

afterAll(async () => {
  await t?.close();
});

describe('AC-D1 employees with and without login (HR-01, HR-03)', () => {
  it('links a staff user by membership: name and contact come from the login; bank details are masked', async () => {
    m.e1 = await employee({
      membershipId: nurse.membershipId,
      departmentId: m.nursing.id,
      designation: 'Staff Nurse',
      bankAccount: '123456789012',
      bankIfsc: 'SBIN0001234',
    });
    expect(m.e1).toMatchObject({
      membershipId: nurse.membershipId,
      name: 'Staff Person',
      email: nurse.email,
      status: 'active',
      department: { id: m.nursing.id, name: 'Nursing' },
      bank: { accountLast4: '9012', ifsc: 'SBIN0001234', name: null },
    });
    expect(m.e1.number).toMatch(/^EMP\d{5}$/);
    expect(JSON.stringify(m.e1)).not.toContain('123456789012');
    const [row] = await withAdmin(
      async (c) =>
        (
          await c.query(
            'SELECT full_name, email, phone, bank_account_enc, bank_account_last4 FROM app.employees WHERE id = $1',
            [m.e1.id],
          )
        ).rows,
    );
    // HR-01: nothing of the person is copied; HR-03: the account number is stored encrypted.
    expect(row).toMatchObject({ full_name: null, email: null, phone: null, bank_account_last4: '9012' });
    expect(row.bank_account_enc).toBeTruthy();
    expect(row.bank_account_enc).not.toContain('123456789012');
    const twice = await hr.agent.post('/api/v1/employees').send({
      branchId: tenant.branchId,
      membershipId: nurse.membershipId,
      designation: 'Nurse',
      employmentType: 'permanent',
      joinedOn: first,
    });
    expect(twice.status).toBe(409);
    expect(twice.body.code).toBe('duplicate');
  });

  it('adds people without a login by name, with validation', async () => {
    const base = {
      branchId: tenant.branchId,
      designation: 'Housekeeper',
      employmentType: 'contract',
      joinedOn: first,
    };
    const both = await hr.agent
      .post('/api/v1/employees')
      .send({ ...base, membershipId: nurse.membershipId, fullName: 'Someone Else' });
    expect(both.status).toBe(422);
    expect((await hr.agent.post('/api/v1/employees').send(base)).status).toBe(422);
    expect(
      (await hr.agent.post('/api/v1/employees').send({ ...base, fullName: 'Kamala Devi', phone: '98450' }))
        .status,
    ).toBe(422);
    m.e2 = await employee({
      fullName: 'Kamala Devi',
      phone: '+919845012345',
      designation: 'Housekeeper',
      employmentType: 'contract',
    });
    expect(m.e2).toMatchObject({
      membershipId: null,
      name: 'Kamala Devi',
      phone: '+919845012345',
      department: null,
    });
    m.e3 = await employee({ fullName: 'Ravi Kumar', designation: 'Ward Clerk' });
    m.e4 = await employee({
      fullName: 'Leela Mathew',
      designation: 'Senior Nurse',
      departmentId: m.nursing.id,
      joinedOn: `${Y - 2}-01-01`,
    });
    // The HR manager's own record, added by the owner.
    m.e5 = await employee({ membershipId: hr.membershipId, designation: 'HR Manager' }, api());
    m.e6 = await employee({
      fullName: 'Arun Prasad',
      designation: 'Pharmacist',
      departmentId: m.pharmacy.id,
    });
    expect(new Set([m.e1, m.e2, m.e3, m.e4, m.e5, m.e6].map((e) => e.number)).size).toBe(6);
  });

  it('changes an employee; the name of a staff user stays with their login', async () => {
    const fromLogin = await hr.agent.patch(`/api/v1/employees/${m.e1.id}`).set(ifMatch(m.e1.version)).send({
      fullName: 'Changed Name',
    });
    expect(fromLogin.status).toBe(422);
    expect(fromLogin.body.errors[0].code).toBe('from_login');
    expect((await hr.agent.patch(`/api/v1/employees/${m.e1.id}`).send({ designation: 'X' })).status).toBe(
      428,
    );
    m.e1 = await patch(hr.agent, `/api/v1/employees/${m.e1.id}`, m.e1.version, {
      designation: 'Senior Staff Nurse',
      emergencyContactName: 'Joseph Varghese',
      emergencyContactPhone: '+919845099999',
    });
    expect(m.e1).toMatchObject({
      designation: 'Senior Staff Nurse',
      emergencyContact: { name: 'Joseph Varghese', phone: '+919845099999' },
      version: 2,
    });
    const stale = await hr.agent
      .patch(`/api/v1/employees/${m.e1.id}`)
      .set(ifMatch(1))
      .send({ designation: 'Ward Sister' });
    expect(stale.status).toBe(412);
  });

  it('links a login given later; one employee record per person', async () => {
    m.e3 = await act(hr.agent, `/api/v1/employees/${m.e3.id}/link`, m.e3.version, {
      membershipId: reception.membershipId,
    });
    expect(m.e3).toMatchObject({ membershipId: reception.membershipId, name: 'Staff Person', phone: null });
    const [row] = await withAdmin(
      async (c) => (await c.query('SELECT full_name FROM app.employees WHERE id = $1', [m.e3.id])).rows,
    );
    expect(row.full_name).toBeNull();
    const taken = await hr.agent
      .post(`/api/v1/employees/${m.e2.id}/link`)
      .set(ifMatch(m.e2.version))
      .send({ membershipId: nurse.membershipId });
    expect(taken.status).toBe(409);
    const already = await hr.agent
      .post(`/api/v1/employees/${m.e1.id}/link`)
      .set(ifMatch(m.e1.version))
      .send({ membershipId: reception.membershipId });
    expect(already.status).toBe(409);
  });

  it('records leaving once, not before joining', async () => {
    const early = await hr.agent
      .post(`/api/v1/employees/${m.e2.id}/leaving`)
      .set(ifMatch(m.e2.version))
      .send({ leftOn: shift(first, -1), reason: 'Resigned' });
    expect(early.status).toBe(422);
    m.e2 = await act(hr.agent, `/api/v1/employees/${m.e2.id}/leaving`, m.e2.version, {
      leftOn,
      reason: 'Resigned',
    });
    expect(m.e2).toMatchObject({ status: 'left', leftOn, leavingReason: 'Resigned' });
    const again = await hr.agent
      .post(`/api/v1/employees/${m.e2.id}/leaving`)
      .set(ifMatch(m.e2.version))
      .send({ leftOn, reason: 'Resigned' });
    expect(again.status).toBe(409);
  });

  it('lists the employees the caller covers, with search', async () => {
    const all = (await get(hr.agent, '/api/v1/employees', { branchId: tenant.branchId, status: 'all' }))
      .data as Json[];
    expect(all.map((e) => e.id).sort()).toEqual(
      [m.e1.id, m.e2.id, m.e3.id, m.e4.id, m.e5.id, m.e6.id].sort(),
    );
    const working = (await get(hr.agent, '/api/v1/employees', { branchId: tenant.branchId })).data as Json[];
    expect(working.map((e) => e.id)).not.toContain(m.e2.id);
    expect(
      (await get(hr.agent, '/api/v1/employees', { status: 'all', q: 'kamala' })).data.map((e: Json) => e.id),
    ).toEqual([m.e2.id]);
    expect(
      (await get(hr.agent, '/api/v1/employees', { status: 'all', q: m.e4.number })).data.map(
        (e: Json) => e.id,
      ),
    ).toEqual([m.e4.id]);
    // A head of department sees the staff of their department only: not another department's, and not the staff
    // without a department, who belong to the branch (Q-4).
    const mine = ((await get(head, '/api/v1/employees', { status: 'all' })).data as Json[]).map((e) => e.id);
    expect(mine.sort()).toEqual([m.e1.id, m.e4.id].sort());
    expect((await head.get(`/api/v1/employees/${m.e6.id}`)).status).toBe(404);
    expect((await head.get(`/api/v1/employees/${m.e5.id}`)).status).toBe(404);
    expect((await reception.agent.get('/api/v1/employees')).status).toBe(403);
    expect((await head.post('/api/v1/employees').send({ fullName: 'X Y' })).status).toBe(403);
  });
});

describe('AC-D2 credentials and expiry alerts (R15-61)', () => {
  it('keeps registrations and licences with their expiry state', async () => {
    const add = (employeeId: string, body: Json) =>
      create(hr.agent, `/api/v1/employees/${employeeId}/credentials`, { kind: 'registration', ...body });
    m.expiring = await add(m.e1.id, {
      title: 'Nursing registration',
      number: 'KNC 52831',
      authority: 'Kerala Nursing Council',
      issuedOn: `${Y - 3}-04-01`,
      expiresOn: shift(today, 10),
    });
    m.expired = await add(m.e1.id, {
      title: 'BLS certificate',
      kind: 'certification',
      expiresOn: shift(today, -3),
    });
    m.lifetime = await add(m.e1.id, { title: 'Diploma in nursing', kind: 'other' });
    m.dropped = await add(m.e1.id, { title: 'Old licence', kind: 'licence', expiresOn: shift(today, 20) });
    m.leaver = await add(m.e2.id, {
      title: 'Housekeeping licence',
      kind: 'licence',
      expiresOn: shift(today, 5),
    });
    expect([m.expiring.state, m.expired.state, m.lifetime.state]).toEqual([
      'expiring',
      'expired',
      'no_expiry',
    ]);
    const backwards = await hr.agent
      .patch(`/api/v1/employee-credentials/${m.expiring.id}`)
      .set(ifMatch(m.expiring.version))
      .send({ expiresOn: `${Y - 4}-01-01` });
    expect(backwards.status).toBe(422);
    m.dropped = await patch(hr.agent, `/api/v1/employee-credentials/${m.dropped.id}`, m.dropped.version, {
      isActive: false,
    });
    expect(m.dropped.state).toBe('inactive');
    const expiring = (
      await get(hr.agent, '/api/v1/employee-credentials/expiring', { branchId: tenant.branchId })
    ).data as Json[];
    // Active credentials of current employees only.
    expect(expiring.map((c) => c.id).sort()).toEqual([m.expiring.id, m.expired.id].sort());
    expect(
      (await get(api(), `/api/v1/employees/${m.e1.id}`)).credentials.map((c: Json) => c.id),
    ).toHaveLength(4);
    // A head of department follows the registrations of their staff.
    const theirs = (await get(head, '/api/v1/employee-credentials/expiring', { branchId: tenant.branchId }))
      .data as Json[];
    expect(theirs.map((c) => c.id).sort()).toEqual([m.expiring.id, m.expired.id].sort());
    expect((await reception.agent.post(`/api/v1/employees/${m.e1.id}/credentials`).send({})).status).toBe(
      403,
    );
  });

  it('emails the employee and the HR mailbox once per expiry date; a renewal is alerted again', async () => {
    await setting('hr.alertEmail', 'hr.office@example.test', { scopeType: 'organization' });
    const jobs = t.app.get(HrJobs);
    expect(await tx((db) => jobs.alertTenant(db, tenant.id))).toBe(2);
    const sent = await withAdmin(
      async (c) =>
        (
          await c.query(
            `SELECT resource_id, recipient FROM app.notifications
              WHERE tenant_id = $1 AND template = 'hr.credential_expiring' ORDER BY recipient`,
            [tenant.id],
          )
        ).rows as { resource_id: string; recipient: string }[],
    );
    expect(sent.filter((n) => n.resource_id === m.expiring.id).map((n) => n.recipient)).toEqual(
      ['hr.office@example.test', nurse.email].sort(),
    );
    expect(sent.some((n) => n.resource_id === m.leaver.id || n.resource_id === m.dropped.id)).toBe(false);
    expect(await tx((db) => jobs.alertTenant(db, tenant.id))).toBe(0);
    m.expiring = await patch(hr.agent, `/api/v1/employee-credentials/${m.expiring.id}`, m.expiring.version, {
      expiresOn: shift(today, 25),
    });
    expect(await tx((db) => jobs.alertTenant(db, tenant.id))).toBe(1);
  });
});

describe('AC-D3 shifts and rosters (R15-62)', () => {
  it('keeps shifts per branch, including night shifts', async () => {
    m.gen = await create(hr.agent, '/api/v1/shifts', {
      branchId: tenant.branchId,
      code: 'GEN',
      name: 'General',
      startsAt: '09:00',
      endsAt: '17:00',
    });
    expect(m.gen).toMatchObject({ crossesMidnight: false, minutes: 480, lateGraceMinutes: 10 });
    m.night = await create(hr.agent, '/api/v1/shifts', {
      branchId: tenant.branchId,
      code: 'NGT',
      name: 'Night',
      startsAt: '22:00',
      endsAt: '06:00',
    });
    expect(m.night).toMatchObject({ crossesMidnight: true, minutes: 480 });
    const dup = await hr.agent
      .post('/api/v1/shifts')
      .send({ branchId: tenant.branchId, code: 'gen', name: 'Again', startsAt: '08:00', endsAt: '16:00' });
    expect(dup.status).toBe(409);
    const flat = await hr.agent
      .post('/api/v1/shifts')
      .send({ branchId: tenant.branchId, code: 'ZERO', name: 'Zero', startsAt: '08:00', endsAt: '08:00' });
    expect(flat.status).toBe(422);
    m.old = await create(hr.agent, '/api/v1/shifts', {
      branchId: tenant.branchId,
      code: 'OLD',
      name: 'Old',
      startsAt: '07:00',
      endsAt: '15:00',
    });
    m.old = await patch(hr.agent, `/api/v1/shifts/${m.old.id}`, m.old.version, { isActive: false });
    // Shifts are set up by HR; heads of department roster with them.
    expect(
      (
        await head
          .post('/api/v1/shifts')
          .send({ branchId: tenant.branchId, code: 'H', name: 'H', startsAt: '08:00', endsAt: '14:00' })
      ).status,
    ).toBe(403);
    expect((await get(hr.agent, '/api/v1/shifts', { branchId: tenant.branchId })).data).toHaveLength(3);
    expect((await reception.agent.get('/api/v1/shifts').query({ branchId: tenant.branchId })).status).toBe(
      403,
    );
  });

  it('plans a shift or a weekly off per employee and day, inside employment', async () => {
    const week = [mon, tue, wed, thu, fri, sat].map((date) => ({
      employeeId: m.e1.id,
      date,
      shiftId: date === tue ? m.night.id : m.gen.id,
    }));
    const saved = await ok(
      await hr.agent.put('/api/v1/rosters').send({
        entries: [
          ...week,
          { employeeId: m.e1.id, date: sun, weeklyOff: true },
          { employeeId: m.e1.id, date: nextMon, shiftId: m.gen.id },
        ],
      }),
      200,
      'roster',
    );
    expect(saved).toEqual({ saved: 8, cleared: 0 });
    const cleared = await ok(
      await hr.agent
        .put('/api/v1/rosters')
        .send({ entries: [{ employeeId: m.e1.id, date: nextMon, shiftId: null }] }),
      200,
      'clear',
    );
    expect(cleared).toEqual({ saved: 0, cleared: 1 });
    const roster = await get(hr.agent, '/api/v1/rosters', {
      branchId: tenant.branchId,
      departmentId: m.nursing.id,
      from: mon,
      to: sun,
    });
    expect(roster.employees.map((e: Json) => e.id).sort()).toEqual([m.e1.id, m.e4.id].sort());
    const entries = (roster.entries as Json[]).filter((e) => e.employeeId === m.e1.id);
    expect(entries).toHaveLength(7);
    expect(entries.find((e) => e.date === tue)!.shift.code).toBe('NGT');
    expect(entries.find((e) => e.date === sun)).toMatchObject({ weeklyOff: true, shift: null });
    const before = await hr.agent
      .put('/api/v1/rosters')
      .send({ entries: [{ employeeId: m.e1.id, date: shift(first, -1), shiftId: m.gen.id }] });
    expect(before.status).toBe(422);
    expect(before.body.errors[0].code).toBe('not_employed');
    const inactive = await hr.agent
      .put('/api/v1/rosters')
      .send({ entries: [{ employeeId: m.e4.id, date: mon, shiftId: m.old.id }] });
    expect(inactive.status).toBe(422);
    // A head of department rosters their own department only.
    expect(
      (
        await ok(
          await head
            .put('/api/v1/rosters')
            .send({ entries: [{ employeeId: m.e4.id, date: mon, shiftId: m.gen.id }] }),
          200,
          'head',
        )
      ).saved,
    ).toBe(1);
    expect(
      (
        await head
          .put('/api/v1/rosters')
          .send({ entries: [{ employeeId: m.e3.id, date: mon, shiftId: m.gen.id }] })
      ).status,
    ).toBe(404);
    const tooLong = await hr.agent
      .get('/api/v1/rosters')
      .query({ branchId: tenant.branchId, from: mon, to: shift(mon, 60) });
    expect(tooLong.status).toBe(422);
    const own = await get(nurse.agent, '/api/v1/me/hr/roster', { from: mon, to: sun });
    expect(own.entries).toHaveLength(7);
  });

  it("lets a head of department open their department's roster and the branch's shifts (M9)", async () => {
    expect((await get(head, '/api/v1/shifts', { branchId: tenant.branchId })).data).toHaveLength(3);
    const roster = await get(head, '/api/v1/rosters', { branchId: tenant.branchId, from: mon, to: sun });
    expect(roster.employees.map((e: Json) => e.id).sort()).toEqual([m.e1.id, m.e4.id].sort());
    expect(roster.entries.some((e: Json) => e.employeeId === m.e1.id && e.date === tue)).toBe(true);
    expect(
      (await reception.agent.get('/api/v1/rosters').query({ branchId: tenant.branchId, from: mon, to: sun }))
        .status,
    ).toBe(403);
  });
});

describe('AC-D4 attendance by hand and by import (R15-63)', () => {
  it('marks a day by hand with late and overtime minutes from the roster', async () => {
    m.monEntry = await create(hr.agent, '/api/v1/attendance', {
      employeeId: m.e1.id,
      date: mon,
      status: 'present',
      inTime: '09:20',
      outTime: '17:30',
    });
    expect(m.monEntry).toMatchObject({
      status: 'present',
      shift: { code: 'GEN' },
      lateMinutes: 10,
      overtimeMinutes: 10,
      source: 'manual',
    });
    expect(m.monEntry.inAt).toBe(new Date(`${mon}T03:50:00.000Z`).toISOString());
    const post = (body: Json) => hr.agent.post('/api/v1/attendance').send({ employeeId: m.e1.id, ...body });
    expect((await post({ date: mon, status: 'present' })).status).toBe(409);
    expect((await post({ date: shift(today, 1), status: 'present' })).body.errors[0].code).toBe('future');
    expect((await post({ date: shift(first, -1), status: 'present' })).body.errors[0].code).toBe(
      'not_employed',
    );
    expect((await post({ date: wed, status: 'absent', inTime: '09:00' })).body.errors[0].code).toBe(
      'no_times',
    );
    expect((await post({ date: wed, status: 'present', outTime: '17:00' })).status).toBe(422);
    // Heads of department roster and approve leave; HR keeps attendance.
    expect(
      (await head.post('/api/v1/attendance').send({ employeeId: m.e4.id, date: mon, status: 'present' }))
        .status,
    ).toBe(403);
  });

  it('carries a night shift past midnight', async () => {
    const night = await create(hr.agent, '/api/v1/attendance', {
      employeeId: m.e1.id,
      date: tue,
      status: 'present',
      inTime: '22:05',
      outTime: '06:10',
    });
    expect(night).toMatchObject({ shift: { code: 'NGT' }, lateMinutes: 0, overtimeMinutes: 5 });
    expect((Date.parse(night.outAt) - Date.parse(night.inAt)) / 60_000).toBe(485);
    expect(night.outAt.slice(0, 10)).toBe(wed);
  });

  it('changes an entry: a day without times loses them', async () => {
    m.monEntry = await patch(hr.agent, `/api/v1/attendance/${m.monEntry.id}`, m.monEntry.version, {
      status: 'absent',
    });
    expect(m.monEntry).toMatchObject({
      status: 'absent',
      inAt: null,
      outAt: null,
      lateMinutes: 0,
      overtimeMinutes: 0,
    });
  });

  it('imports a biometric export: all rows are checked first, nothing is saved while one is wrong', async () => {
    const csv = (rows: string[]) => ['Emp No,Day,Status,Check In,Check Out', ...rows].join('\r\n');
    const bad = await hr.agent.post('/api/v1/attendance/import').send({
      branchId: tenant.branchId,
      csv: csv([
        `${m.e1.number},${dmy(wed)},A,,`,
        `EMP99999,${wed},P,09:00,17:00`,
        `${m.e1.number},${thu},X,,`,
        `${m.e1.number},${fri},P,9.30,17:00`,
        `${m.e2.number},${shift(leftOn, 1)},P,09:00,17:00`,
        `${m.e1.number},${dmy(wed)},A,,`,
        `${m.e1.number},${prev.year}-02-30,P,09:00,17:00`,
      ]),
    });
    expect(bad.status).toBe(422);
    expect((bad.body.errors as Json[]).map((e) => [e.field, e.code])).toEqual([
      ['csv.line3', 'unknown_employee'],
      ['csv.line4', 'status'],
      ['csv.line5', 'time'],
      ['csv.line6', 'not_employed'],
      ['csv.line7', 'duplicate'],
      // 30 February does not exist (m3).
      ['csv.line8', 'date'],
    ]);
    const day = await get(hr.agent, '/api/v1/attendance/day', { branchId: tenant.branchId, date: wed });
    expect(day.data.find((r: Json) => r.employee.id === m.e1.id).entry).toBeNull();
    expect(
      (
        await hr.agent
          .post('/api/v1/attendance/import')
          .send({ branchId: tenant.branchId, csv: 'employee,date\nX,Y' })
      ).body.errors[0].code,
    ).toBe('header');

    const done = await ok(
      await hr.agent.post('/api/v1/attendance/import').send({
        branchId: tenant.branchId,
        csv: csv([
          `${m.e1.number},${dmy(wed)},A,,`,
          `${m.e1.number},${fri},HD,09:00,13:00`,
          `${m.e1.number},${sat},p,09:00,18:30`,
          `${m.e1.number},${mon},Present,09:00,17:00`,
        ]),
      }),
      200,
      'import',
    );
    expect(done).toEqual({ created: 3, updated: 1 });
    const saturday = await get(hr.agent, '/api/v1/attendance/day', { branchId: tenant.branchId, date: sat });
    expect(saturday.data.find((r: Json) => r.employee.id === m.e1.id)).toMatchObject({
      rostered: { code: 'GEN' },
      entry: { status: 'present', source: 'import', overtimeMinutes: 90, lateMinutes: 0 },
    });
  });

  it("counts a month's attendance for HR and for the employee", async () => {
    const month = await get(hr.agent, '/api/v1/attendance/month', {
      branchId: tenant.branchId,
      departmentId: m.nursing.id,
      year: prev.year,
      month: prev.month,
    });
    const counts = month.data.find((r: Json) => r.employee.id === m.e1.id).counts;
    // The branch holiday counts as a paid day off (Q-2).
    expect(counts).toMatchObject({
      present: 3,
      halfDay: 1,
      absent: 1,
      weeklyOff: 1,
      holiday: 1,
      lateDays: 0,
      overtimeMinutes: 95,
    });
    expect(counts.unmarked).toBe(daysInMonth - 7);
    const own = await get(nurse.agent, '/api/v1/me/hr/attendance', { year: prev.year, month: prev.month });
    expect(own.counts).toEqual(counts);
    expect(own.data).toHaveLength(5);
  });
});

describe('AC-D5 leave types, requests, approval, balances (R15-64)', () => {
  it('keeps leave types of the organization', async () => {
    m.cl = await create(hr.agent, '/api/v1/leave-types', {
      code: 'CL',
      name: 'Casual leave',
      yearlyDays: 12,
      carryForwardMax: 5,
    });
    m.lwp = await create(hr.agent, '/api/v1/leave-types', {
      code: 'LWP',
      name: 'Leave without pay',
      yearlyDays: 0,
      isPaid: false,
    });
    // Q-3: a prorated type gives people joining or leaving a share of the year.
    m.el = await create(hr.agent, '/api/v1/leave-types', {
      code: 'EL',
      name: 'Earned leave',
      yearlyDays: 15,
      prorated: true,
    });
    expect([m.cl.prorated, m.el.prorated]).toEqual([false, true]);
    expect(
      (await hr.agent.post('/api/v1/leave-types').send({ code: 'cl', name: 'Again', yearlyDays: 1 })).status,
    ).toBe(409);
    expect(
      (await hr.agent.post('/api/v1/leave-types').send({ code: 'SL', name: 'Sick', yearlyDays: 1.3 })).status,
    ).toBe(422);
    expect(
      (
        await reception.agent
          .post('/api/v1/leave-types')
          .send({ code: 'ML', name: 'Maternity', yearlyDays: 180 })
      ).status,
    ).toBe(403);
    // Every staff member reads the leave types.
    expect((await get(reception.agent, '/api/v1/leave-types')).data.map((x: Json) => x.code).sort()).toEqual([
      'CL',
      'EL',
      'LWP',
    ]);
  });

  it('takes requests within the balance, without overlaps, in working days', async () => {
    const own = (body: Json) =>
      nurse.agent.post('/api/v1/me/hr/leave-requests').send({ reason: 'Family function', ...body });
    m.thuLeave = await ok(await own({ leaveTypeId: m.cl.id, from: thu, to: thu }), 201, 'own leave');
    expect(m.thuLeave).toMatchObject({ status: 'pending', days: 1, employee: { id: m.e1.id } });
    expect((await own({ leaveTypeId: m.cl.id, from: thu, to: fri })).body.code).toBe('overlap');
    // 12 working days asked (13 days less the branch holiday) while 11 remain beside the pending request.
    const tooMuch = await own({ leaveTypeId: m.cl.id, from: nextMon, to: shift(nextMon, 12) });
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.body.code).toBe('insufficient_balance');
    expect(
      (await own({ leaveTypeId: m.cl.id, from: `${Y}-12-31`, to: `${Y + 1}-01-01` })).body.errors[0].code,
    ).toBe('year');
    // Sunday is rostered as a weekly off.
    expect((await own({ leaveTypeId: m.cl.id, from: sun, to: sun })).body.errors[0].code).toBe('no_days');
    // Leave for Wednesday, which the biometric import marked absent (M1).
    m.wedLeave = await ok(
      await own({ leaveTypeId: m.cl.id, from: wed, to: wed, reason: 'Fever' }),
      201,
      'wednesday',
    );
    m.lwpLeave = await ok(await own({ leaveTypeId: m.lwp.id, from: nextMon, to: nextMon }), 201, 'unpaid');
    m.satLeave = await ok(
      await own({ leaveTypeId: m.cl.id, from: sat, to: sat, halfDay: true }),
      201,
      'half day',
    );
    expect(m.satLeave.days).toBe(0.5);
    m.giveBack = await ok(
      await own({ leaveTypeId: m.cl.id, from: week2Fri, to: week2Fri }),
      201,
      'give back',
    );
    const back = await act(
      nurse.agent,
      `/api/v1/me/hr/leave-requests/${m.giveBack.id}/cancel`,
      m.giveBack.version,
    );
    expect(back.status).toBe('cancelled');
    // The branch holiday is not a leave day (Q-2).
    const around = await ok(
      await own({ leaveTypeId: m.cl.id, from: holiday, to: week2Fri }),
      201,
      'around the holiday',
    );
    expect(around.days).toBe(2);
    await act(nurse.agent, `/api/v1/me/hr/leave-requests/${around.id}/cancel`, around.version);
  });

  it('is decided by leave approvers and reporting managers; nobody decides their own leave', async () => {
    // Every staff member may list, but sees only the requests they may decide (M6).
    expect((await get(nurse.agent, '/api/v1/leave-requests', { branchId: tenant.branchId })).data).toEqual(
      [],
    );
    const waiting = (
      await get(head, '/api/v1/leave-requests', { branchId: tenant.branchId, status: 'pending' })
    ).data as Json[];
    expect(waiting.map((r) => r.id).sort()).toEqual(
      [m.thuLeave.id, m.wedLeave.id, m.lwpLeave.id, m.satLeave.id].sort(),
    );
    m.thuLeave = await act(head, `/api/v1/leave-requests/${m.thuLeave.id}/approve`, m.thuLeave.version, {
      note: 'Approved by the head of nursing',
    });
    expect(m.thuLeave).toMatchObject({ status: 'approved', decisionNote: 'Approved by the head of nursing' });
    m.wedLeave = await act(head, `/api/v1/leave-requests/${m.wedLeave.id}/approve`, m.wedLeave.version);
    m.lwpLeave = await act(head, `/api/v1/leave-requests/${m.lwpLeave.id}/approve`, m.lwpLeave.version);
    m.satLeave = await act(head, `/api/v1/leave-requests/${m.satLeave.id}/approve`, m.satLeave.version);
    // An approver gives the reason for cancelling (m10).
    expect(
      (
        await head
          .post(`/api/v1/leave-requests/${m.satLeave.id}/cancel`)
          .set(ifMatch(m.satLeave.version))
          .send({})
      ).status,
    ).toBe(422);
    m.satLeave = await act(head, `/api/v1/leave-requests/${m.satLeave.id}/cancel`, m.satLeave.version, {
      note: 'Came to work',
    });
    expect(m.satLeave.status).toBe('cancelled');
    // Leave that has started is given back only through an approver (M7).
    const started = await nurse.agent
      .post(`/api/v1/me/hr/leave-requests/${m.thuLeave.id}/cancel`)
      .set(ifMatch(m.thuLeave.version))
      .send({});
    expect(started.status).toBe(409);

    // The HR manager's own request goes to someone else.
    const mine = await ok(
      await hr.agent
        .post('/api/v1/me/hr/leave-requests')
        .send({ leaveTypeId: m.cl.id, from: fri, to: fri, reason: 'Personal work' }),
      201,
      'hr own leave',
    );
    expect(
      (await hr.agent.post(`/api/v1/leave-requests/${mine.id}/approve`).set(ifMatch(mine.version)).send({}))
        .status,
    ).toBe(409);
    expect(
      (await api().post(`/api/v1/leave-requests/${mine.id}/reject`).set(ifMatch(mine.version)).send({}))
        .status,
    ).toBe(422);
    const rejected = await act(api(), `/api/v1/leave-requests/${mine.id}/reject`, mine.version, {
      note: 'Audit week',
    });
    expect(rejected).toMatchObject({ status: 'rejected', decisionNote: 'Audit week' });
    expect(
      (
        await api()
          .post(`/api/v1/leave-requests/${mine.id}/cancel`)
          .set(ifMatch(rejected.version))
          .send({ note: 'Closed anyway' })
      ).status,
    ).toBe(409);

    // A reporting manager without leave:approve decides their team's leave, and nobody else's (M6).
    m.e4 = await patch(hr.agent, `/api/v1/employees/${m.e4.id}`, m.e4.version, { reportsTo: m.e3.id });
    const loop = await hr.agent
      .patch(`/api/v1/employees/${m.e3.id}`)
      .set(ifMatch(m.e3.version))
      .send({ reportsTo: m.e4.id });
    expect(loop.body.errors[0].code).toBe('loop');
    const teamLeave = await create(hr.agent, '/api/v1/leave-requests', {
      employeeId: m.e4.id,
      leaveTypeId: m.lwp.id,
      from: week2Sat,
      to: week2Sat,
      reason: 'Paper form',
    });
    const team = (
      await get(reception.agent, '/api/v1/leave-requests', { branchId: tenant.branchId, status: 'pending' })
    ).data as Json[];
    expect(team.map((r) => r.id)).toEqual([teamLeave.id]);
    expect(
      (await act(reception.agent, `/api/v1/leave-requests/${teamLeave.id}/approve`, teamLeave.version))
        .status,
    ).toBe('approved');
    expect(
      (
        await reception.agent
          .post(`/api/v1/leave-requests/${m.wedLeave.id}/cancel`)
          .set(ifMatch(m.wedLeave.version))
          .send({ note: 'Not my team' })
      ).status,
    ).toBe(404);
    // A head of department cannot decide leave outside their department.
    const clerk = await create(hr.agent, '/api/v1/leave-requests', {
      employeeId: m.e3.id,
      leaveTypeId: m.cl.id,
      from: wed,
      to: wed,
      reason: 'Paper form',
    });
    expect(
      (await head.post(`/api/v1/leave-requests/${clerk.id}/approve`).set(ifMatch(clerk.version)).send({}))
        .status,
    ).toBe(404);
  });

  it('keeps calendar-year balances with adjustments, proration and carry-forward', async () => {
    const balances = async (employeeId: string, year: number) =>
      (await get(hr.agent, `/api/v1/employees/${employeeId}/leave-balances`, { year })).data as Json[];
    const of = (list: Json[], code: string) => list.find((b) => b.leaveType.code === code)!;
    let b = await balances(m.e1.id, prev.year);
    expect(of(b, 'CL')).toMatchObject({
      tracked: true,
      entitled: 12,
      carried: 0,
      taken: 2,
      pending: 0,
      balance: 10,
    });
    expect(of(b, 'LWP')).toMatchObject({ tracked: false, taken: 1, balance: 0 });
    // Joined at the start of last month: the months from then to December, in half days (Q-3).
    expect(of(b, 'EL').entitled).toBe(Math.floor(((15 * (13 - prev.month)) / 12) * 2) / 2);
    await create(hr.agent, `/api/v1/employees/${m.e1.id}/leave-adjustments`, {
      leaveTypeId: m.cl.id,
      year: prev.year,
      days: 2,
      reason: 'Opening balance from the register',
    });
    b = await balances(m.e1.id, prev.year);
    expect(of(b, 'CL')).toMatchObject({ adjusted: 2, balance: 12 });
    const untracked = await hr.agent
      .post(`/api/v1/employees/${m.e1.id}/leave-adjustments`)
      .send({ leaveTypeId: m.lwp.id, year: prev.year, days: 1, reason: 'No balance kept' });
    expect(untracked.status).toBe(422);
    expect(
      (
        await head
          .post(`/api/v1/employees/${m.e4.id}/leave-adjustments`)
          .send({ leaveTypeId: m.cl.id, year: Y, days: 1, reason: 'Head' })
      ).status,
    ).toBe(403);
    const own = await get(nurse.agent, '/api/v1/me/hr/leave', { year: prev.year });
    expect(of(own.balances.data, 'CL').balance).toBe(12);
    expect((own.requests as Json[]).map((r) => r.id)).toContain(m.thuLeave.id);

    // Two years of service: 12 a year, at most 5 carried. Fourteen days taken last year leave 3 to carry.
    const long = await create(hr.agent, '/api/v1/leave-requests', {
      employeeId: m.e4.id,
      leaveTypeId: m.cl.id,
      from: `${Y - 1}-02-01`,
      to: `${Y - 1}-02-14`,
      reason: 'Long leave',
    });
    expect(long.days).toBe(14);
    await act(hr.agent, `/api/v1/leave-requests/${long.id}/approve`, long.version);
    expect(of(await balances(m.e4.id, Y - 1), 'CL')).toMatchObject({ carried: 5, taken: 14, balance: 3 });
    expect(of(await balances(m.e4.id, Y), 'CL')).toMatchObject({
      entitled: 12,
      carried: 3,
      taken: 0,
      balance: 15,
    });
  });

  it('counts approved leave over an absence, and a leave day nobody approved as loss of pay (M1, M2)', async () => {
    await create(hr.agent, '/api/v1/attendance', {
      employeeId: m.e1.id,
      date: week2Tue,
      status: 'leave',
      note: 'Said so on the phone',
    });
    const month = await get(hr.agent, '/api/v1/attendance/month', {
      branchId: tenant.branchId,
      departmentId: m.nursing.id,
      year: prev.year,
      month: prev.month,
    });
    // Wednesday's absence is covered by its approved leave; Thursday, the unpaid Monday and that Tuesday are leave.
    expect(month.data.find((r: Json) => r.employee.id === m.e1.id).counts).toMatchObject({
      present: 3,
      halfDay: 1,
      absent: 0,
      leave: 4,
      weeklyOff: 1,
      holiday: 1,
    });
  });
});

describe('AC-D6 payroll components, run, approval, payslip (R15-65, HR-02, HR-03, P15-1)', () => {
  it('keeps pay components: fixed amounts and percentages of fixed components', async () => {
    const component = (body: Json) =>
      hr.agent.post('/api/v1/pay-components').send({ kind: 'earning', ...body });
    m.basic = await ok(await component({ code: 'BASIC', name: 'Basic pay', calc: 'fixed' }), 201, 'basic');
    m.hra = await ok(
      await component({
        code: 'HRA',
        name: 'House rent allowance',
        calc: 'percent',
        percentOf: [m.basic.id],
      }),
      201,
      'hra',
    );
    m.welfare = await ok(
      await component({
        code: 'WELFARE',
        name: 'Staff welfare',
        kind: 'deduction',
        calc: 'fixed',
        prorated: false,
      }),
      201,
      'welfare',
    );
    expect(m.hra.percentOf).toEqual([{ id: m.basic.id, code: 'BASIC' }]);
    expect(
      (await component({ code: 'CONV', name: 'Of HRA', calc: 'percent', percentOf: [m.hra.id] })).body
        .errors[0].code,
    ).toBe('not_fixed');
    expect((await component({ code: 'CONV', name: 'No base', calc: 'percent' })).status).toBe(422);
    expect(
      (await component({ code: 'CONV', name: 'Fixed', calc: 'fixed', percentOf: [m.basic.id] })).status,
    ).toBe(422);
    expect((await component({ code: 'basic', name: 'Again', calc: 'fixed' })).status).toBe(409);
    expect(
      (
        await reception.agent
          .post('/api/v1/pay-components')
          .send({ code: 'X', name: 'X', kind: 'earning', calc: 'fixed' })
      ).status,
    ).toBe(403);
    // Pay is seen only by payroll staff (HR-03).
    expect((await head.get('/api/v1/pay-components')).status).toBe(403);
  });

  it('sets pay structures that only payroll staff see; amounts stay out of the audit trail', async () => {
    const put = (employeeId: string, lines: Json[]) =>
      hr.agent.put(`/api/v1/employees/${employeeId}/pay`).send({ lines });
    const e1 = await ok(
      await put(m.e1.id, [
        { componentId: m.basic.id, amountMinor: 3_000_000 },
        { componentId: m.hra.id, rateBp: 4000 },
        { componentId: m.welfare.id, amountMinor: 20_000 },
      ]),
      200,
      'pay e1',
    );
    expect(e1).toMatchObject({ grossMinor: 4_200_000, deductionsMinor: 20_000, netMinor: 4_180_000 });
    await ok(await put(m.e2.id, [{ componentId: m.basic.id, amountMinor: 1_500_000 }]), 200, 'pay e2');
    m.e7 = await employee({ fullName: 'Suresh Babu', designation: 'Driver' });
    await ok(await put(m.e7.id, [{ componentId: m.basic.id, amountMinor: 1_000_000 }]), 200, 'pay e7');
    expect((await put(m.e4.id, [{ componentId: m.basic.id, rateBp: 100 }])).status).toBe(422);
    expect(
      (
        await put(m.e4.id, [
          { componentId: m.basic.id, amountMinor: 1 },
          { componentId: m.basic.id, amountMinor: 2 },
        ])
      ).status,
    ).toBe(422);
    expect((await head.get(`/api/v1/employees/${m.e1.id}/pay`)).status).toBe(403);
    expect((await reception.agent.get(`/api/v1/employees/${m.e1.id}/pay`)).status).toBe(403);
    expect((await get(hr.agent, `/api/v1/employees/${m.e1.id}/pay`)).netMinor).toBe(4_180_000);
    const [audit] = await withAdmin(
      async (c) =>
        (
          await c.query(
            `SELECT changes FROM audit.events WHERE tenant_id = $1 AND action = 'pay_structure.changed' AND resource_id = $2`,
            [tenant.id, m.e1.id],
          )
        ).rows,
    );
    expect(audit.changes).toEqual({ components: ['BASIC', 'HRA', 'WELFARE'] });
    // A component employees are paid with keeps its calculation.
    const recast = await hr.agent
      .patch(`/api/v1/pay-components/${m.basic.id}`)
      .set(ifMatch(m.basic.version))
      .send({ calc: 'percent', percentOf: [m.welfare.id] });
    expect(recast.status).toBe(409);
    expect(recast.body.code).toBe('in_use');
  });

  it('works out payslips from pay and attendance: loss of pay, unpaid leave, days outside employment', async () => {
    m.run = await create(hr.agent, '/api/v1/payroll-runs', {
      branchId: tenant.branchId,
      year: prev.year,
      month: prev.month,
    });
    expect(m.run.run).toMatchObject({ status: 'draft', employees: 3 });
    expect(m.run.run.number).toMatch(/\/PAY\//);
    // Half of Friday, the unpaid Monday and the leave day nobody approved; the approved leave and the holiday are paid.
    const lop = 2.5;
    const basic = Math.round((3_000_000 * (daysInMonth - lop)) / daysInMonth);
    const hra = Math.round((basic * 4000) / 10_000);
    expect(slipOf(m.run, m.e1.id)).toMatchObject({
      daysInMonth,
      paidDays: daysInMonth - lop,
      lopDays: lop,
      grossMinor: basic + hra,
      deductionsMinor: 20_000,
      netMinor: basic + hra - 20_000,
      bankAccountLast4: '9012',
      designation: 'Senior Staff Nurse',
      department: 'Nursing',
      status: 'draft',
    });
    expect(slipOf(m.run, m.e1.id).lines.map((l: Json) => [l.code, l.kind, l.amountMinor])).toEqual([
      ['BASIC', 'earning', basic],
      ['HRA', 'earning', hra],
      ['WELFARE', 'deduction', 20_000],
    ]);
    // The housekeeper left on the 10th: the days after are outside employment.
    expect(slipOf(m.run, m.e2.id)).toMatchObject({
      paidDays: 10,
      lopDays: daysInMonth - 10,
      netMinor: Math.round((1_500_000 * 10) / daysInMonth),
    });
    expect(slipOf(m.run, m.e7.id)).toMatchObject({ paidDays: daysInMonth, lopDays: 0, netMinor: 1_000_000 });
    expect(m.run.run.netMinor).toBe(
      slipOf(m.run, m.e1.id).netMinor + slipOf(m.run, m.e2.id).netMinor + slipOf(m.run, m.e7.id).netMinor,
    );
    // Staff without pay set get no payslip, and the run lists them (m9).
    expect(m.run.withoutPayslip.map((e: Json) => e.id).sort()).toEqual(
      [m.e3.id, m.e4.id, m.e5.id, m.e6.id].sort(),
    );

    const again = await hr.agent
      .post('/api/v1/payroll-runs')
      .send({ branchId: tenant.branchId, year: prev.year, month: prev.month });
    expect(again.status).toBe(409);
    const ahead = new Date(Date.UTC(Y, ist.getUTCMonth() + 1, 1));
    const future = await hr.agent
      .post('/api/v1/payroll-runs')
      .send({ branchId: tenant.branchId, year: ahead.getUTCFullYear(), month: ahead.getUTCMonth() + 1 });
    expect(future.status).toBe(422);
    // Draft pay is not shown to the employee (HR-03), nor to staff without payroll access.
    expect((await get(nurse.agent, '/api/v1/me/hr/payslips')).data).toEqual([]);
    expect((await head.get('/api/v1/payroll-runs').query({ branchId: tenant.branchId })).status).toBe(403);
  });

  it('adds and removes arrears and recoveries on a draft run', async () => {
    const net = slipOf(m.run, m.e1.id).netMinor;
    m.run = await act(
      hr.agent,
      `/api/v1/payroll-runs/${m.run.run.id}/adjustments`,
      m.run.run.version,
      {
        employeeId: m.e1.id,
        kind: 'earning',
        label: 'Night duty arrears',
        amountMinor: 100_000,
        reason: 'Last month not paid',
      },
      201,
    );
    expect(slipOf(m.run, m.e1.id).netMinor).toBe(net + 100_000);
    expect(slipOf(m.run, m.e1.id).lines.at(-1)).toMatchObject({
      name: 'Night duty arrears',
      adjustment: true,
    });
    const outside = await hr.agent
      .post(`/api/v1/payroll-runs/${m.run.run.id}/adjustments`)
      .set(ifMatch(m.run.run.version))
      .send({
        employeeId: m.e5.id,
        kind: 'earning',
        label: 'Bonus',
        amountMinor: 100,
        reason: 'Not in the run',
      });
    expect(outside.body.errors[0].code).toBe('not_in_run');
    const recalculated = await act(
      hr.agent,
      `/api/v1/payroll-runs/${m.run.run.id}/recalculate`,
      m.run.run.version,
    );
    expect(slipOf(recalculated, m.e1.id).netMinor).toBe(net + 100_000);
    m.run = await act(
      hr.agent,
      `/api/v1/payroll-adjustments/${recalculated.adjustments[0].id}/remove`,
      recalculated.run.version,
    );
    expect(m.run.adjustments).toEqual([]);
    expect(slipOf(m.run, m.e1.id).netMinor).toBe(net);
  });

  it('is approved once the month is over, by someone other than its preparer, from current figures', async () => {
    // The HR manager prepares payroll; approval needs payroll:approve (owner and admin).
    expect(
      (
        await hr.agent
          .post(`/api/v1/payroll-runs/${m.run.run.id}/approve`)
          .set(ifMatch(m.run.run.version))
          .send({})
      ).status,
    ).toBe(403);
    // Q-1 (M3): this month can be worked out as a draft, but approved only when it is over.
    const current = await create(hr.agent, '/api/v1/payroll-runs', {
      branchId: tenant.branchId,
      year: Y,
      month: ist.getUTCMonth() + 1,
    });
    const early = await api()
      .post(`/api/v1/payroll-runs/${current.run.id}/approve`)
      .set(ifMatch(current.run.version))
      .send({});
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('month_not_over');
    await act(hr.agent, `/api/v1/payroll-runs/${current.run.id}/cancel`, current.run.version, {
      reason: 'Too early',
    });
    // Never with a negative net pay.
    m.run = await act(
      hr.agent,
      `/api/v1/payroll-runs/${m.run.run.id}/adjustments`,
      m.run.run.version,
      {
        employeeId: m.e2.id,
        kind: 'deduction',
        label: 'Advance recovery',
        amountMinor: 5_000_000,
        reason: 'More than the pay',
      },
      201,
    );
    const negative = await api()
      .post(`/api/v1/payroll-runs/${m.run.run.id}/approve`)
      .set(ifMatch(m.run.run.version))
      .send({});
    expect(negative.status).toBe(409);
    expect(negative.body.code).toBe('negative_net');
    m.run = await act(
      hr.agent,
      `/api/v1/payroll-adjustments/${m.run.adjustments[0].id}/remove`,
      m.run.run.version,
    );
    // M4: approval works out the payslips again, so an absence marked after the draft is paid as such.
    await create(hr.agent, '/api/v1/attendance', { employeeId: m.e1.id, date: week2Sat, status: 'absent' });
    m.run = await act(api(), `/api/v1/payroll-runs/${m.run.run.id}/approve`, m.run.run.version);
    expect(m.run.run).toMatchObject({ status: 'approved', approvedBy: 'Owner Person' });
    expect(m.run.run.approvedAt).toBeTruthy();
    const basic = Math.round((3_000_000 * (daysInMonth - 3.5)) / daysInMonth);
    expect(slipOf(m.run, m.e1.id)).toMatchObject({
      lopDays: 3.5,
      netMinor: basic + Math.round((basic * 4000) / 10_000) - 20_000,
      status: 'approved',
    });
  });

  it('is final once approved, and closes the month for attendance and leave (HR-02)', async () => {
    const run = m.run.run;
    for (const path of ['recalculate', 'cancel', 'adjustments'])
      expect(
        (
          await hr.agent
            .post(`/api/v1/payroll-runs/${run.id}/${path}`)
            .set(ifMatch(run.version))
            .send(
              path === 'cancel'
                ? { reason: 'Too late' }
                : path === 'adjustments'
                  ? {
                      employeeId: m.e1.id,
                      kind: 'earning',
                      label: 'Late',
                      amountMinor: 1,
                      reason: 'Too late',
                    }
                  : {},
            )
        ).status,
        path,
      ).toBe(409);
    const wedEntry = (
      await get(hr.agent, '/api/v1/attendance/day', { branchId: tenant.branchId, date: wed })
    ).data.find((r: Json) => r.employee.id === m.e1.id).entry;
    const locked = await hr.agent
      .patch(`/api/v1/attendance/${wedEntry.id}`)
      .set(ifMatch(wedEntry.version))
      .send({ status: 'present' });
    expect(locked.status).toBe(409);
    expect(locked.body.code).toBe('payroll_locked');
    expect(
      (
        await hr.agent
          .post('/api/v1/attendance')
          .send({ employeeId: m.e1.id, date: week2Thu, status: 'present' })
      ).body.code,
    ).toBe('payroll_locked');
    expect(
      (
        await hr.agent
          .post('/api/v1/attendance/import')
          .send({ branchId: tenant.branchId, csv: `employee,date,status\n${m.e1.number},${week2Thu},P` })
      ).body.code,
    ).toBe('payroll_locked');
    expect(
      (
        await nurse.agent
          .post('/api/v1/me/hr/leave-requests')
          .send({ leaveTypeId: m.cl.id, from: week2Fri, to: week2Fri, reason: 'Too late' })
      ).body.code,
    ).toBe('payroll_locked');
    const slipId = slipOf(m.run, m.e1.id).id;
    await expect(
      withAdmin((c) => c.query('UPDATE app.payslips SET net_minor = 0 WHERE id = $1', [slipId])),
    ).rejects.toThrow(/payroll run is final/);
    await expect(
      withAdmin((c) => c.query('UPDATE app.payroll_runs SET net_minor = 0 WHERE id = $1', [run.id])),
    ).rejects.toThrow(/finalized record cannot be modified/);
  });

  it('shows approved payslips to the employee, with the PDF; nobody else sees them without payroll access', async () => {
    const mine = (await get(nurse.agent, '/api/v1/me/hr/payslips')).data as [Json];
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      year: prev.year,
      month: prev.month,
      netMinor: slipOf(m.run, m.e1.id).netMinor,
    });
    expect(mine[0].lines).toBeUndefined();
    const slip = await get(nurse.agent, `/api/v1/me/hr/payslips/${mine[0].id}`);
    expect(slip.lines).toHaveLength(3);
    expect((await nurse.agent.get(`/api/v1/me/hr/payslips/${slipOf(m.run, m.e2.id).id}`)).status).toBe(404);
    expect((await nurse.agent.get(`/api/v1/payslips/${mine[0].id}`)).status).toBe(403);
    // The PDF says that nothing statutory is computed (P15-1, M8).
    const texts: string[] = [];
    const pdfService = t.app.get(PdfService);
    const render = pdfService.render.bind(pdfService);
    const spy = vi.spyOn(pdfService, 'render').mockImplementation((size, info, draw) =>
      render(size, info, (w) => {
        const text = w.text.bind(w);
        w.text = (value, opts) => {
          texts.push(value);
          return text(value, opts);
        };
        draw(w);
      }),
    );
    try {
      const pdf = await nurse.agent.get(`/api/v1/me/hr/payslips/${mine[0].id}/pdf`).buffer(true);
      expect(pdf.status).toBe(200);
      expect(pdf.headers['content-type']).toContain('application/pdf');
      expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    } finally {
      spy.mockRestore();
    }
    expect(texts).toContain(STATUTORY_NOTE);
    const staff = await hr.agent.get(`/api/v1/payslips/${slipOf(m.run, m.e2.id).id}/pdf`).buffer(true);
    expect(staff.status).toBe(200);
  });

  it('pays an employee once a month after a transfer between branches (M5)', async () => {
    await setLimit(tenant.id, 'branches', 5);
    const second = await create(api(), '/api/v1/branches', {
      hospitalId: tenant.hospitalId,
      code: 'MAIN-2',
      name: 'Second Branch',
      type: 'clinic',
    });
    m.e7 = await patch(hr.agent, `/api/v1/employees/${m.e7.id}`, m.e7.version, { branchId: second.id });
    const there = await create(hr.agent, '/api/v1/payroll-runs', {
      branchId: second.id,
      year: prev.year,
      month: prev.month,
    });
    expect(there.run.employees).toBe(0);
    expect(there.withoutPayslip.map((e: Json) => e.id)).toEqual([m.e7.id]);
    // Last month is final for them, though the second branch has approved nothing.
    const late = await hr.agent
      .post('/api/v1/attendance')
      .send({ employeeId: m.e7.id, date: mon, status: 'present' });
    expect(late.body.code).toBe('payroll_locked');
  });

  it('cancels a draft run with a reason; the month can then be run again', async () => {
    const draft = await create(hr.agent, '/api/v1/payroll-runs', {
      branchId: tenant.branchId,
      year: prev2.year,
      month: prev2.month,
    });
    expect(
      (
        await hr.agent
          .post(`/api/v1/payroll-runs/${draft.run.id}/cancel`)
          .set(ifMatch(draft.run.version))
          .send({})
      ).status,
    ).toBe(422);
    const cancelled = await act(hr.agent, `/api/v1/payroll-runs/${draft.run.id}/cancel`, draft.run.version, {
      reason: 'Started too early',
    });
    expect(cancelled.run).toMatchObject({ status: 'cancelled', cancelReason: 'Started too early' });
    expect(cancelled.withoutPayslip).toEqual([]);
    await create(hr.agent, '/api/v1/payroll-runs', {
      branchId: tenant.branchId,
      year: prev2.year,
      month: prev2.month,
    });
  });
});

describe('AC-D7 permissions, isolation, entitlement, self-service (R15-66)', () => {
  it('shows staff their own record only; people without one see that it is missing', async () => {
    const own = await get(nurse.agent, '/api/v1/me/hr/employee');
    expect(own.employee).toMatchObject({ id: m.e1.id, bank: { accountLast4: '9012' } });
    expect(own.credentials).toHaveLength(4);
    expect(await get(head, '/api/v1/me/hr/employee')).toEqual({ employee: null, credentials: [] });
    expect((await head.get('/api/v1/me/hr/leave')).status).toBe(404);
    expect((await head.get('/api/v1/me/hr/payslips')).status).toBe(404);
  });

  it('keeps every record inside its organization', async () => {
    const o = t.tenant(other.id);
    for (const path of [
      `/api/v1/employees/${m.e1.id}`,
      `/api/v1/employees/${m.e1.id}/pay`,
      `/api/v1/employees/${m.e1.id}/leave-balances`,
      `/api/v1/payroll-runs/${m.run.run.id}`,
      `/api/v1/payslips/${slipOf(m.run, m.e1.id).id}`,
    ])
      expect((await o.get(path)).status, path).toBe(404);
    expect(
      (await o.patch(`/api/v1/employee-credentials/${m.lifetime.id}`).set(ifMatch(1)).send({ title: 'Mine' }))
        .status,
    ).toBe(404);
    expect(
      (await o.patch(`/api/v1/attendance/${m.monEntry.id}`).set(ifMatch(1)).send({ status: 'present' }))
        .status,
    ).toBe(404);
    expect(
      (
        await o
          .post(`/api/v1/leave-requests/${m.thuLeave.id}/cancel`)
          .set(ifMatch(1))
          .send({ note: 'Not ours' })
      ).status,
    ).toBe(404);
    expect((await get(o, '/api/v1/employees', { status: 'all' })).data).toEqual([]);
    expect((await get(o, '/api/v1/leave-types')).data).toEqual([]);
    expect(await get(o, '/api/v1/me/hr/employee')).toEqual({ employee: null, credentials: [] });
  });

  it('turns HR off by entitlement: screens, self-service and credential alerts', async () => {
    // A renewal that is due for an alert (m7).
    m.expiring = await patch(hr.agent, `/api/v1/employee-credentials/${m.expiring.id}`, m.expiring.version, {
      expiresOn: shift(today, 28),
    });
    await withAdmin((c) =>
      c.query(
        `INSERT INTO platform.entitlement_overrides (id, tenant_id, key, value, reason, approved_by)
         VALUES (gen_random_uuid(), $1, 'feature.module.hr', '{"enabled": false}', 'test', gen_random_uuid())`,
        [tenant.id],
      ),
    );
    try {
      for (const [as, path, q] of [
        [hr.agent, '/api/v1/employees', {}],
        [hr.agent, '/api/v1/shifts', { branchId: tenant.branchId }],
        [hr.agent, '/api/v1/leave-types', {}],
        [api(), '/api/v1/payroll-runs', { branchId: tenant.branchId }],
        [nurse.agent, '/api/v1/me/hr/employee', {}],
        [nurse.agent, '/api/v1/me/hr/payslips', {}],
      ] as const) {
        const res = await as.get(path).query(q);
        expect(res.status, path).toBe(403);
        expect(res.body.type).toMatch(/entitlement/);
      }
      expect(await tx((db) => t.app.get(HrJobs).alertTenant(db, tenant.id))).toBe(0);
    } finally {
      await withAdmin((c) =>
        c.query(
          `UPDATE platform.entitlement_overrides SET revoked_at = now() WHERE tenant_id = $1 AND key = 'feature.module.hr'`,
          [tenant.id],
        ),
      );
    }
    expect((await hr.agent.get('/api/v1/employees')).status).toBe(200);
    expect(await tx((db) => t.app.get(HrJobs).alertTenant(db, tenant.id))).toBe(1);
  });
});
