import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AnalyticsJobs } from '../../src/modules/analytics';
import { DatabaseService, Db } from '../../src/platform/database';
import { NotificationTemplates } from '../../src/platform/notifications';
import type { NotificationRow } from '../../src/platform/notifications';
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
 * Phase 16A acceptance (docs/phases/PHASE_16_ENTERPRISE_INTEGRATIONS.md §4–§5, AC-A1…AC-A5; rules AN-01…AN-03):
 * dashboard figures per scope and range against the range before, trends and comparison, scheduled reports sent
 * and logged, and permissions, isolation and entitlement. The browser test is e2e/tests/phase16a.spec.ts (AC-A6).
 * The time zone is chosen so that local time is about noon while the run lasts, as in the billing tests.
 */

let t: TestApp;
let tenant: RegisteredTenant;
let other: RegisteredTenant;
const api = () => t.tenant(tenant.id);

const offsetHours = (() => {
  let o = 12 - new Date().getUTCHours();
  if (o < -12) o += 24;
  if (o > 14) o -= 24;
  return o;
})();
const TZ = offsetHours === 0 ? 'Etc/GMT' : `Etc/GMT${offsetHours > 0 ? '-' : '+'}${Math.abs(offsetHours)}`;
const localDay = (days = 0) =>
  new Date(Date.now() + offsetHours * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
const today = localDay();
const yesterday = localDay(-1);
const word = () =>
  Array.from({ length: 7 }, (_, i) =>
    String.fromCharCode((i ? 97 : 65) + Math.floor(Math.random() * 26)),
  ).join('');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const m: Json = {};
const names: string[] = [];
let branchB: string;
const doctors: Record<string, string> = {};
let branchAdmin: Agent;
let reception: Agent;

async function ok(res: { status: number; body: unknown }, status: number, what: string) {
  if (res.status !== status) throw new Error(`${what} ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as Json;
}
const create = async (as: Agent, path: string, body: Record<string, unknown> = {}, status = 201) =>
  ok(await as.post(path).send(body), status, path);
const tx = <T>(fn: (db: Db) => Promise<T>) => t.app.get(DatabaseService).tenantTransaction(tenant.id, fn);
const dashboard = (as: Agent, q: Record<string, string>) =>
  as.get('/api/v1/analytics/dashboard').query({ from: today, to: today, ...q });

async function visit(branchId: string) {
  const name = `${word()} ${word()}`;
  names.push(name);
  const p = await create(api(), '/api/v1/patients', { branchId, name, sex: 'female', ageYears: 40 });
  const w = await create(api(), '/api/v1/queue/walk-in', {
    branchId,
    doctorId: doctors[branchId],
    patientId: p.id,
    visitTypeId: m.newVisit.id,
  });
  const bill = await create(api(), `/api/v1/visits/${w.encounterId}/bills`);
  return { patientId: p.id as string, bill };
}

beforeAll(async () => {
  t = await createTestApp();
  tenant = await registerTenant(t, tenantInput());
  other = await registerTenant(t, tenantInput());
  await setLimit(tenant.id, 'branches', 5);
  branchB = (
    await create(api(), '/api/v1/branches', {
      hospitalId: tenant.hospitalId,
      code: 'SOUTH',
      name: 'South Branch',
      type: 'clinic',
    })
  ).id;
  for (const [scopeType, scopeId] of [
    ['organization', tenant.id],
    ['branch', tenant.branchId],
    ['branch', branchB],
  ])
    await ok(
      await api().put('/api/v1/settings/general.timeZone').send({ scopeType, scopeId, value: TZ }),
      200,
      'time zone',
    );
  for (const branchId of [tenant.branchId, branchB])
    await ok(
      await api()
        .put(`/api/v1/branches/${branchId}/hours`)
        .send({
          sessions: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
            weekday,
            opensAt: '00:00',
            closesAt: '23:59',
          })),
        }),
      200,
      'hours',
    );
  // One doctor per branch: a doctor's hours may not overlap across branches.
  for (const branchId of [tenant.branchId, branchB]) {
    const d = await addUser(t, tenant.id, [{ roleKey: 'doctor', scopeType: 'branch', scopeId: branchId }], {
      isPrescriber: true,
    });
    doctors[branchId] = d.membershipId;
    await ok(
      await api()
        .put(`/api/v1/doctors/${d.membershipId}/profile`)
        .send({ registrationCouncil: 'State Medical Council', registrationNumber: `R${word()}` }),
      200,
      'profile',
    );
    await ok(
      await api()
        .put(`/api/v1/doctors/${d.membershipId}/availability`)
        .send({
          rows: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
            branchId,
            weekday,
            startsAt: '00:00',
            endsAt: '23:45',
            slotMinutes: 15,
            validFrom: localDay(-2),
          })),
        }),
      200,
      'availability',
    );
  }
  branchAdmin = (
    await addUser(t, tenant.id, [{ roleKey: 'branch_admin', scopeType: 'branch', scopeId: tenant.branchId }])
  ).agent;
  reception = (
    await addUser(t, tenant.id, [{ roleKey: 'receptionist', scopeType: 'branch', scopeId: tenant.branchId }])
  ).agent;

  const cat = await create(api(), '/api/v1/masters/service-categories', {
    code: `C${word()}`,
    name: 'Consultation',
  });
  const consult = await create(api(), '/api/v1/masters/services', {
    code: `OPC${word()}`,
    name: 'OPD consultation',
    kind: 'consultation',
    categoryId: cat.id,
  });
  m.newVisit = await create(api(), '/api/v1/masters/visit-types', {
    code: `N${word()}`,
    name: 'New consultation',
    category: 'new',
    defaultMinutes: 15,
    serviceId: consult.id,
  });
  await create(api(), '/api/v1/tariffs', {
    serviceId: consult.id,
    scopeType: 'organization',
    amountMinor: 50000,
  });

  // Branch A: two visits of ₹500. The first is paid, then ₹100 is credited and refunded; the second is unpaid.
  // An advance deposit of ₹1,000. Branch B: one visit paid by UPI.
  m.a1 = await visit(tenant.branchId);
  m.a2 = await visit(tenant.branchId);
  m.b1 = await visit(branchB);
  await create(api(), `/api/v1/bills/${m.a1.bill.id}/payments`, { amountMinor: 50000, mode: 'cash' });
  await create(api(), `/api/v1/bills/${m.a1.bill.id}/credit-notes`, {
    reason: 'Consultation fee reduced',
    lines: [{ lineNo: 1, amountMinor: 10000 }],
  });
  await create(api(), `/api/v1/bills/${m.a1.bill.id}/refunds`, {
    amountMinor: 10000,
    mode: 'cash',
    reason: 'Fee reduced',
  });
  await create(api(), '/api/v1/deposits', {
    branchId: tenant.branchId,
    patientId: m.a2.patientId,
    amountMinor: 100000,
    mode: 'cash',
  });
  await create(api(), `/api/v1/bills/${m.b1.bill.id}/payments`, {
    amountMinor: 50000,
    mode: 'upi',
    reference: 'UPI-778',
  });

  // Staff at branch A: one present, one on a half day.
  const employee = (fullName: string) =>
    create(api(), '/api/v1/employees', {
      branchId: tenant.branchId,
      employmentType: 'permanent',
      joinedOn: localDay(-30),
      fullName,
      designation: 'Staff Nurse',
    });
  m.e1 = await employee('Asha Kumari');
  m.e2 = await employee('Meena Rani');
  await create(api(), '/api/v1/attendance', { employeeId: m.e1.id, date: today, status: 'present' });
  await create(api(), '/api/v1/attendance', { employeeId: m.e2.id, date: today, status: 'half_day' });
});
afterAll(async () => t.close());

describe('AC-A1 dashboard figures per scope and range (R16-1 to R16-5, AN-02)', () => {
  it('adds up the organization from issued documents, against the range before', async () => {
    const d = await ok(await dashboard(api(), { scopeType: 'organization' }), 200, 'dashboard');
    expect(d.scope).toMatchObject({ type: 'organization', id: tenant.id });
    expect(d.range).toEqual({ from: today, to: today, days: 1 });
    expect(d.previousRange).toEqual({ from: yesterday, to: yesterday });
    expect(d.current.activity).toMatchObject({
      patientsRegistered: 3,
      opdVisits: 3,
      emergencyArrivals: 0,
      admissions: 0,
      discharges: 0,
      averageStayDays: null,
      bedOccupancyPercent: null,
      surgeriesCompleted: 0,
    });
    expect(d.current.clinical).toEqual({
      labResults: 0,
      labMedianTurnaroundHours: null,
      radiologyReports: 0,
      prescriptions: 0,
    });
    // Billed: 3 × ₹500 less the ₹100 credit note. Collected: ₹500 + ₹500 + ₹1,000 deposit − ₹100 refund.
    expect(d.current.money).toEqual({
      billedMinor: 140000,
      collectedMinor: 190000,
      patientDueMinor: 50000,
      payerDueMinor: 0,
      pharmacySalesMinor: 0,
    });
    expect(d.current.staff).toEqual({
      employeesWorking: 2,
      attendanceRatePercent: 75,
      leaveDays: 0,
      payrollCostMinor: 0,
    });
    expect(d.previous.activity.opdVisits).toBe(0);
    expect(d.previous.money.billedMinor).toBe(0);
  });

  it('counts one branch only for a branch scope (AN-01)', async () => {
    const a = await ok(await dashboard(api(), { scopeType: 'branch', scopeId: tenant.branchId }), 200, 'A');
    expect(a.scope).toMatchObject({ type: 'branch', id: tenant.branchId });
    expect(a.current.activity).toMatchObject({ patientsRegistered: 2, opdVisits: 2 });
    expect(a.current.money).toMatchObject({
      billedMinor: 90000,
      collectedMinor: 140000,
      patientDueMinor: 50000,
    });
    expect(a.comparison).toEqual([]);
    const b = await ok(await dashboard(api(), { scopeType: 'branch', scopeId: branchB }), 200, 'B');
    expect(b.current.activity).toMatchObject({ patientsRegistered: 1, opdVisits: 1 });
    expect(b.current.money).toMatchObject({ billedMinor: 50000, collectedMinor: 50000, patientDueMinor: 0 });
    expect(b.current.staff).toMatchObject({ employeesWorking: 0, attendanceRatePercent: null });
  });

  it('splits billing by department and payer, adding up to the billed figure (R16-4)', async () => {
    const d = await ok(
      await dashboard(api(), { scopeType: 'hospital', scopeId: tenant.hospitalId }),
      200,
      'd',
    );
    expect(d.byPayer).toEqual([{ payer: 'self', billedMinor: 140000 }]);
    expect(d.byDepartment.reduce((s: number, x: Json) => s + x.billedMinor, 0)).toBe(140000);
  });

  it('checks the range and the scope', async () => {
    const cases: Record<string, string>[] = [
      { scopeType: 'organization', from: today, to: yesterday },
      { scopeType: 'organization', from: localDay(-400), to: today },
      { scopeType: 'hospital' },
      { scopeType: 'ward', scopeId: tenant.branchId },
    ];
    for (const q of cases) {
      const res = await dashboard(api(), q);
      expect(res.status, JSON.stringify(q)).toBe(422);
    }
    // A full year is allowed.
    expect((await dashboard(api(), { scopeType: 'organization', from: localDay(-365) })).status).toBe(200);
  });
});

describe('AC-A2 trends and comparison (R16-6, R16-7)', () => {
  it('gives daily points, weekly beyond 92 days', async () => {
    const week = await ok(
      await dashboard(api(), { scopeType: 'organization', from: localDay(-6) }),
      200,
      'w',
    );
    expect(week.trend.bucket).toBe('day');
    expect(week.trend.points).toHaveLength(7);
    expect(week.trend.points.at(-1)).toEqual({
      date: today,
      opdVisits: 3,
      admissions: 0,
      collectedMinor: 190000,
    });
    const long = await ok(
      await dashboard(api(), { scopeType: 'organization', from: localDay(-120) }),
      200,
      'l',
    );
    expect(long.trend.bucket).toBe('week');
    expect(long.trend.points.length).toBeGreaterThanOrEqual(18);
    expect(long.trend.points.length).toBeLessThanOrEqual(19);
    expect(long.trend.points[0].date).toBe(localDay(-120));
    expect(long.trend.points.reduce((s: number, p: Json) => s + p.opdVisits, 0)).toBe(3);
    expect(long.trend.points.reduce((s: number, p: Json) => s + p.collectedMinor, 0)).toBe(190000);
  });

  it('compares the branches of a hospital and the hospitals of the organization', async () => {
    const h = await ok(
      await dashboard(api(), { scopeType: 'hospital', scopeId: tenant.hospitalId }),
      200,
      'h',
    );
    expect(h.comparison).toHaveLength(2);
    expect(h.comparison.find((r: Json) => r.id === tenant.branchId)).toMatchObject({
      opdVisits: 2,
      admissions: 0,
      billedMinor: 90000,
      collectedMinor: 140000,
    });
    expect(h.comparison.find((r: Json) => r.id === branchB)).toMatchObject({
      name: 'South Branch',
      opdVisits: 1,
      billedMinor: 50000,
      collectedMinor: 50000,
    });
    const o = await ok(await dashboard(api(), { scopeType: 'organization' }), 200, 'o');
    expect(o.comparison).toEqual([
      expect.objectContaining({
        id: tenant.hospitalId,
        opdVisits: 3,
        billedMinor: 140000,
        collectedMinor: 190000,
      }),
    ]);
  });

  it('downloads the dashboard as CSV without patient data, and audits the export', async () => {
    const res = await dashboard(api(), { scopeType: 'organization', format: 'csv' });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    const csv = res.text;
    expect(csv).toContain('"Billed",1400.00,0.00,');
    expect(csv).toContain('"Collected",1900.00,0.00,');
    expect(csv).toContain('"OPD visits",3,0,');
    for (const name of names) expect(csv).not.toContain(name);
    const audited = await withAdmin(
      async (c) =>
        (
          await c.query(
            `SELECT count(*)::int AS n FROM audit.events WHERE tenant_id = $1 AND action = 'analytics.exported'`,
            [tenant.id],
          )
        ).rows[0].n as number,
    );
    expect(audited).toBe(1);
  });
});

describe('AC-A4 scheduled reports (R16-9, AN-03)', () => {
  it('schedules, pauses and resumes a report', async () => {
    const bad = await api()
      .post('/api/v1/report-schedules')
      .send({ name: 'Daily', scopeType: 'organization', frequency: 'daily', recipients: ['not-an-email'] });
    expect(bad.status).toBe(422);
    m.daily = await create(api(), '/api/v1/report-schedules', {
      name: 'Daily figures',
      scopeType: 'organization',
      frequency: 'daily',
      recipients: ['Owner.Office@example.test', 'owner.office@example.test', 'cfo@example.test'],
    });
    expect(m.daily).toMatchObject({
      scope: { type: 'organization', id: tenant.id },
      frequency: 'daily',
      recipients: ['owner.office@example.test', 'cfo@example.test'],
      isActive: true,
      lastSentAt: null,
      version: 1,
    });
    const next = new Date(m.daily.nextRunAt);
    expect(next.getTime()).toBeGreaterThan(Date.now());
    expect(next.getTime() - Date.now()).toBeLessThanOrEqual(24 * 3_600_000);
    // 07:00 local time.
    expect(new Date(next.getTime() + offsetHours * 3_600_000).toISOString().slice(11, 16)).toBe('07:00');

    m.weekly = await create(api(), '/api/v1/report-schedules', {
      name: 'South weekly',
      scopeType: 'branch',
      scopeId: branchB,
      frequency: 'weekly',
      recipients: ['south.manager@example.test'],
    });
    const monday = new Date(new Date(m.weekly.nextRunAt).getTime() + offsetHours * 3_600_000);
    expect(monday.getUTCDay()).toBe(1);

    const stale = await api()
      .patch(`/api/v1/report-schedules/${m.daily.id}`)
      .set(ifMatch(9))
      .send({ isActive: false });
    expect(stale.status).toBe(412);
    m.daily = await ok(
      await api().patch(`/api/v1/report-schedules/${m.daily.id}`).set(ifMatch(1)).send({ isActive: false }),
      200,
      'pause',
    );
    expect(m.daily).toMatchObject({ isActive: false, version: 2 });
    const list = await ok(await api().get('/api/v1/report-schedules'), 200, 'list');
    expect(list.data.map((s: Json) => s.name)).toEqual(['Daily figures', 'South weekly']);
    expect(list.data[1].scope.name).toBe('South Branch');
  });

  it('sends due reports once, logs them and emails a summary with a CSV and no patient data', async () => {
    const jobs = t.app.get(AnalyticsJobs);
    const due = async (id: string) =>
      withAdmin((c) =>
        c.query(`UPDATE app.report_schedules SET next_run_at = now() - interval '1 minute' WHERE id = $1`, [
          id,
        ]),
      );
    await due(m.daily.id);
    expect(await tx((db) => jobs.runTenant(db, tenant.id))).toBe(0); // paused
    m.daily = await ok(
      await api().patch(`/api/v1/report-schedules/${m.daily.id}`).set(ifMatch(2)).send({ isActive: true }),
      200,
      'resume',
    );
    expect(new Date(m.daily.nextRunAt).getTime()).toBeGreaterThan(Date.now());
    await due(m.daily.id);
    expect(await tx((db) => jobs.runTenant(db, tenant.id))).toBe(1);
    expect(await tx((db) => jobs.runTenant(db, tenant.id))).toBe(0);

    const sends = await ok(await api().get(`/api/v1/report-schedules/${m.daily.id}/sends`), 200, 'sends');
    expect(sends.data).toEqual([
      expect.objectContaining({ from: yesterday, to: yesterday, recipients: m.daily.recipients }),
    ]);
    const after = (await ok(await api().get('/api/v1/report-schedules'), 200, 'list')).data[0];
    expect(after.lastSentAt).not.toBeNull();
    expect(new Date(after.nextRunAt).getTime()).toBeGreaterThan(Date.now());

    const queued = await withAdmin(
      async (c) =>
        (
          await c.query(
            `SELECT * FROM app.notifications WHERE tenant_id = $1 AND template = 'analytics.report' ORDER BY recipient`,
            [tenant.id],
          )
        ).rows as Json[],
    );
    expect(queued.map((n) => n.recipient)).toEqual(['cfo@example.test', 'owner.office@example.test']);
    const render = t.app.get(NotificationTemplates).get('analytics.report')!;
    const msg = await tx((db) =>
      render(db, { tenantId: tenant.id, resourceId: queued[0]!.resource_id } as unknown as NotificationRow),
    );
    expect(msg!.subject).toContain('Daily figures');
    expect(msg!.text).toContain('OPD visits: 0');
    expect(msg!.text).not.toContain('Payroll cost');
    const csv = msg!.attachments![0]!.content.toString('utf8');
    expect(msg!.attachments![0]!.filename).toBe(`dashboard-${yesterday}-${yesterday}.csv`);
    expect(csv).toContain('"Patients registered",0,');
    for (const name of names) {
      expect(msg!.text).not.toContain(name);
      expect(csv).not.toContain(name);
    }
  });

  it('sends the last whole period on request; a weekly report covers Monday to Sunday', async () => {
    const sent = await create(api(), `/api/v1/report-schedules/${m.weekly.id}/send`, {}, 200);
    const from = new Date(`${sent.from}T00:00:00Z`);
    expect(from.getUTCDay()).toBe(1);
    expect(Date.parse(sent.to) - Date.parse(sent.from)).toBe(6 * 86_400_000);
    expect(sent.to < today).toBe(true);
    const sends = await ok(await api().get(`/api/v1/report-schedules/${m.weekly.id}/sends`), 200, 'sends');
    expect(sends.data).toHaveLength(1);
  });
});

describe('AC-A5 permissions, isolation and entitlement (R16-11, AN-01)', () => {
  it('limits a branch admin to their branch; analytics does not reach up from a branch', async () => {
    const own = await ok(
      await dashboard(branchAdmin, { scopeType: 'branch', scopeId: tenant.branchId }),
      200,
      'own',
    );
    expect(own.current.activity.opdVisits).toBe(2);
    expect(own.current.staff.payrollCostMinor).toBeNull();
    expect((await dashboard(branchAdmin, { scopeType: 'hospital', scopeId: tenant.hospitalId })).status).toBe(
      403,
    );
    expect((await dashboard(branchAdmin, { scopeType: 'organization' })).status).toBe(403);
    expect((await dashboard(branchAdmin, { scopeType: 'branch', scopeId: branchB })).status).toBe(404);
    expect((await branchAdmin.get('/api/v1/report-schedules')).status).toBe(403);
    expect((await dashboard(reception, { scopeType: 'branch', scopeId: tenant.branchId })).status).toBe(403);
  });

  it("never counts or reveals another organization's records", async () => {
    const theirs = t.tenant(other.id);
    const d = await ok(await dashboard(theirs, { scopeType: 'organization' }), 200, 'theirs');
    expect(d.current.activity.opdVisits).toBe(0);
    expect(d.current.money.billedMinor).toBe(0);
    expect((await dashboard(theirs, { scopeType: 'branch', scopeId: tenant.branchId })).status).toBe(404);
    expect((await dashboard(theirs, { scopeType: 'hospital', scopeId: tenant.hospitalId })).status).toBe(404);
    expect((await theirs.get(`/api/v1/report-schedules/${m.daily.id}/sends`)).status).toBe(404);
    expect((await theirs.get('/api/v1/report-schedules')).body.data).toEqual([]);
  });

  it('turns analytics off by entitlement; due reports move on without being sent', async () => {
    await withAdmin((c) =>
      c.query(
        `INSERT INTO platform.entitlement_overrides (id, tenant_id, key, value, reason, approved_by)
         VALUES (gen_random_uuid(), $1, 'feature.module.analytics', '{"enabled": false}', 'test', gen_random_uuid())`,
        [tenant.id],
      ),
    );
    try {
      for (const res of [
        await dashboard(api(), { scopeType: 'organization' }),
        await api().get('/api/v1/report-schedules'),
      ]) {
        expect(res.status).toBe(403);
        expect(res.body.type).toMatch(/entitlement/);
      }
      await withAdmin((c) =>
        c.query(`UPDATE app.report_schedules SET next_run_at = now() - interval '1 minute' WHERE id = $1`, [
          m.weekly.id,
        ]),
      );
      expect(await tx((db) => t.app.get(AnalyticsJobs).runTenant(db, tenant.id))).toBe(0);
      const next = await withAdmin(
        async (c) =>
          (await c.query(`SELECT next_run_at FROM app.report_schedules WHERE id = $1`, [m.weekly.id])).rows[0]
            .next_run_at as Date,
      );
      expect(next.getTime()).toBeGreaterThan(Date.now());
    } finally {
      await withAdmin((c) =>
        c.query(
          `UPDATE platform.entitlement_overrides SET revoked_at = now()
            WHERE tenant_id = $1 AND key = 'feature.module.analytics'`,
          [tenant.id],
        ),
      );
    }
    expect((await dashboard(api(), { scopeType: 'organization' })).status).toBe(200);
  });
});
