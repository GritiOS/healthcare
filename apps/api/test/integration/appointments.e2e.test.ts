import type Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppointmentsService } from '../../src/modules/appointments';
import { DatabaseService } from '../../src/platform/database';
import { NotificationService } from '../../src/platform/notifications';
import { REDIS } from '../../src/platform/redis/redis.module';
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
  uniqueEmail,
  withAdmin,
} from '../helpers/app';

/**
 * Phase 08 acceptance (docs/phases/PHASE_08_APPOINTMENTS.md, AC-01…AC-08).
 *
 * Time-dependent rules are tested against a branch time zone chosen so that the branch's local time is about 06:00
 * when the run starts: the doctor works 08:00–12:00 every day, so "today" always has future slots.
 */

let t: TestApp;
let tenant: RegisteredTenant;
let slug: string;
const api = () => t.tenant(tenant.id);

const offsetHours = (() => {
  let o = 6 - new Date().getUTCHours();
  if (o < -12) o += 24;
  return o;
})();
const TZ = offsetHours === 0 ? 'Etc/GMT' : `Etc/GMT${offsetHours > 0 ? '-' : '+'}${Math.abs(offsetHours)}`;
const OFFSET = `${offsetHours < 0 ? '-' : '+'}${String(Math.abs(offsetHours)).padStart(2, '0')}:00`;
const localDay = (days = 0) =>
  new Date(Date.now() + offsetHours * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
/** ISO instant of a wall-clock time in the branch time zone `days` from today. */
const at = (days: number, time: string) => `${localDay(days)}T${time}:00${OFFSET}`;
const same = (a: string, b: string) => new Date(a).getTime() === new Date(b).getTime();

const word = () =>
  Array.from({ length: 7 }, (_, i) =>
    String.fromCharCode((i ? 97 : 65) + Math.floor(Math.random() * 26)),
  ).join('');
const uniqueName = () => `${word()} ${word()}`;

interface Doctor {
  membershipId: string;
  agent: Agent;
}
let doctor: Doctor;
let doctor2: Doctor;

async function patient(body: Record<string, unknown> = {}, tenantId = tenant.id, branchId = tenant.branchId) {
  const res = await t
    .tenant(tenantId)
    .post('/api/v1/patients')
    .send({ branchId, name: uniqueName(), sex: 'female', ageYears: 40, ...body });
  if (res.status !== 201) throw new Error(`patient ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { id: string; uhid: string; version: number; name: string };
}

async function book(patientId: string, startsAt: string, extra: Record<string, unknown> = {}, as = api()) {
  return as.post('/api/v1/appointments').send({
    branchId: tenant.branchId,
    doctorId: doctor.membershipId,
    patientId,
    startsAt,
    ...extra,
  });
}

async function booked(patientId: string, startsAt: string, extra: Record<string, unknown> = {}) {
  const res = await book(patientId, startsAt, extra);
  if (res.status !== 201) throw new Error(`book ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { id: string; number: string; version: number; status: string; startsAt: string };
}

async function setting(key: string, value: unknown, scopeId = tenant.branchId, tenantId = tenant.id) {
  const res = await t
    .tenant(tenantId)
    .put(`/api/v1/settings/${key}`)
    .send({ scopeType: 'branch', scopeId, value });
  if (res.status !== 200) throw new Error(`setting ${key} ${res.status} ${JSON.stringify(res.body)}`);
}

/** Branch open all day, every day; a prescribing doctor working 08:00–12:00 in 15-minute slots. */
async function setupDoctor(tenantId: string, branchId: string, opts: { online?: boolean } = {}) {
  const owner = t.tenant(tenantId);
  const d = await addUser(t, tenantId, [{ roleKey: 'doctor', scopeType: 'branch', scopeId: branchId }], {
    isPrescriber: true,
  });
  const profile = await owner.put(`/api/v1/doctors/${d.membershipId}/profile`).send({
    registrationCouncil: 'State Medical Council',
    registrationNumber: `R${word()}`,
    onlineBooking: opts.online ?? false,
  });
  if (profile.status !== 200) throw new Error(`profile ${profile.status} ${JSON.stringify(profile.body)}`);
  const rows = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
    branchId,
    weekday,
    startsAt: '08:00',
    endsAt: '12:00',
    slotMinutes: 15,
    validFrom: localDay(-1),
  }));
  const av = await owner.put(`/api/v1/doctors/${d.membershipId}/availability`).send({ rows });
  if (av.status !== 200) throw new Error(`availability ${av.status} ${JSON.stringify(av.body)}`);
  return { membershipId: d.membershipId, agent: d.agent };
}

async function setupBranch(tenantId: string, branchId: string) {
  const hours = await t
    .tenant(tenantId)
    .put(`/api/v1/branches/${branchId}/hours`)
    .send({
      sessions: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt: '07:00', closesAt: '21:00' })),
    });
  if (hours.status !== 200) throw new Error(`hours ${hours.status} ${JSON.stringify(hours.body)}`);
  await setting('general.timeZone', TZ, branchId, tenantId);
}

const tx = <T>(tenantId: string, fn: Parameters<DatabaseService['tenantTransaction']>[1]) =>
  t.app.get(DatabaseService).tenantTransaction(tenantId, fn) as Promise<T>;
const dispatch = (now = new Date()) => t.app.get(NotificationService).dispatchTenant(tenant.id, now);

async function notificationRows(resourceId: string) {
  return withAdmin(
    async (c) =>
      (
        await c.query<{ template: string; status: string; skip_reason: string | null; channel: string }>(
          `SELECT template, status, skip_reason, channel FROM app.notifications WHERE resource_id = $1 ORDER BY created_at`,
          [resourceId],
        )
      ).rows,
  );
}

const mailTo = (email: string) => t.mail.outbox.filter((m) => m.to === email.toLowerCase());

beforeAll(async () => {
  t = await createTestApp();
  const input = tenantInput();
  slug = input.slug;
  tenant = await registerTenant(t, input);
  await setupBranch(tenant.id, tenant.branchId);
  doctor = await setupDoctor(tenant.id, tenant.branchId);
  doctor2 = await setupDoctor(tenant.id, tenant.branchId);
});
afterAll(async () => t.close());

describe('AC-01 schedule and slots', () => {
  it('builds slots in the branch time zone from the doctor availability', async () => {
    const res = await api()
      .get('/api/v1/schedule/day')
      .query({ branchId: tenant.branchId, date: localDay(1), doctorId: doctor.membershipId });
    expect(res.status).toBe(200);
    expect(res.body.timeZone).toBe(TZ);
    const day = res.body.doctors[0];
    expect(day.doctorId).toBe(doctor.membershipId);
    expect(day.slots).toHaveLength(16);
    expect(same(day.slots[0].startsAt, at(1, '08:00'))).toBe(true);
    expect(same(day.slots[15].endsAt, at(1, '12:00'))).toBe(true);
    expect(day.slots[0]).toMatchObject({ capacity: 1, booked: 0, available: true, unavailableReason: null });
    expect(day.sessions[0]).toMatchObject({ overbookLimit: 2, overbooked: 0 });

    const all = await api()
      .get('/api/v1/schedule/day')
      .query({ branchId: tenant.branchId, date: localDay(1) });
    expect(all.body.doctors.map((d: { doctorId: string }) => d.doctorId)).toEqual(
      expect.arrayContaining([doctor.membershipId, doctor2.membershipId]),
    );
  });

  it('enforces capacity, overbooking with a reason and the per-session limit', async () => {
    const [p1, p2, p3, p4] = await Promise.all([patient(), patient(), patient(), patient()]);
    const first = await booked(p1.id, at(1, '08:00'));
    expect(first).toMatchObject({ status: 'booked', source: 'desk', overbooked: false });
    expect(first.number).toMatch(/\d/);

    const full = await book(p2.id, at(1, '08:00'));
    expect(full.status).toBe(409);
    expect(full.body.code).toBe('slot_full');
    const noReason = await book(p2.id, at(1, '08:00'), { overbook: {} });
    expect(noReason.status).toBe(422);
    const over1 = await book(p2.id, at(1, '08:00'), { overbook: { reason: 'Follow-up review' } });
    expect(over1.status).toBe(201);
    expect(over1.body).toMatchObject({ overbooked: true, overbookReason: 'Follow-up review' });
    expect((await book(p3.id, at(1, '08:00'), { overbook: { reason: 'Urgent' } })).status).toBe(201);
    const limit = await book(p4.id, at(1, '08:00'), { overbook: { reason: 'Urgent' } });
    expect(limit.status).toBe(409);
    expect(limit.body.code).toBe('overbook_limit');

    const sched = await api()
      .get('/api/v1/schedule/day')
      .query({ branchId: tenant.branchId, date: localDay(1), doctorId: doctor.membershipId });
    expect(sched.body.doctors[0].slots[0]).toMatchObject({ booked: 3, available: false });
    expect(sched.body.doctors[0].sessions[0].overbooked).toBe(2);

    // The same patient once per doctor per day.
    const dup = await book(p1.id, at(1, '09:00'));
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('already_booked');
    // But with another doctor.
    expect((await book(p1.id, at(1, '09:00'), { doctorId: doctor2.membershipId })).status).toBe(201);
  });

  it('refuses times that are not slots, outside the horizon or in the past', async () => {
    const p = await patient();
    const odd = await book(p.id, at(2, '08:07'));
    expect(odd.status).toBe(422);
    expect(odd.body.errors[0]).toMatchObject({ field: 'startsAt', code: 'not_a_slot' });
    expect((await book(p.id, at(2, '13:00'))).body.errors[0].code).toBe('not_a_slot');
    const far = await book(p.id, at(120, '08:00'));
    expect(far.status).toBe(422);
    expect(far.body.errors[0].code).toBe('too_far');
    const past = await book(p.id, at(-1, '08:00'));
    expect(past.status).toBe(422);
    expect(past.body.errors[0].code).toBe('past');
  });

  it('gives the last place in a slot to exactly one of two concurrent bookings', async () => {
    const [a, b] = await Promise.all([patient(), patient()]);
    const results = await Promise.all([book(a.id, at(1, '10:30')), book(b.id, at(1, '10:30'))]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });
});

describe('AC-02 appointment lifecycle', () => {
  it('reschedules into a new linked appointment, cancels with a reason and protects final records', async () => {
    const p = await patient();
    const a = await booked(p.id, at(2, '08:00'), { source: 'phone', notes: 'First visit' });
    expect(a).toMatchObject({ source: 'phone', notes: 'First visit', version: 1 });

    const noIf = await api()
      .post(`/api/v1/appointments/${a.id}/reschedule`)
      .send({ startsAt: at(2, '09:00') });
    expect(noIf.status).toBe(428);
    const stale = await api()
      .post(`/api/v1/appointments/${a.id}/reschedule`)
      .set(ifMatch(9))
      .send({ startsAt: at(2, '09:00') });
    expect(stale.status).toBe(412);
    const moved = await api()
      .post(`/api/v1/appointments/${a.id}/reschedule`)
      .set(ifMatch(a.version))
      .send({ startsAt: at(2, '09:00') });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ status: 'booked', rescheduledFromId: a.id, notes: 'First visit' });
    expect(same(moved.body.startsAt, at(2, '09:00'))).toBe(true);
    const old = (await api().get(`/api/v1/appointments/${a.id}`)).body;
    expect(old).toMatchObject({ status: 'rescheduled', rescheduledToId: moved.body.id });
    expect(same(old.startsAt, at(2, '08:00'))).toBe(true);
    // The old slot is free again.
    expect((await booked((await patient()).id, at(2, '08:00'))).status).toBe('booked');

    const edit = await api()
      .patch(`/api/v1/appointments/${moved.body.id}`)
      .set(ifMatch(moved.body.version))
      .send({ notes: 'Bring old reports' });
    expect(edit.status).toBe(200);
    expect(edit.body.notes).toBe('Bring old reports');

    const noReason = await api()
      .post(`/api/v1/appointments/${moved.body.id}/cancel`)
      .set(ifMatch(edit.body.version))
      .send({});
    expect(noReason.status).toBe(422);
    const cancelled = await api()
      .post(`/api/v1/appointments/${moved.body.id}/cancel`)
      .set(ifMatch(edit.body.version))
      .send({ reason: 'Patient travelling' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toMatchObject({ status: 'cancelled', cancelReason: 'Patient travelling' });
    const again = await api()
      .post(`/api/v1/appointments/${moved.body.id}/cancel`)
      .set(ifMatch(cancelled.body.version))
      .send({ reason: 'Again' });
    expect(again.status).toBe(409);
    const editCancelled = await api()
      .patch(`/api/v1/appointments/${moved.body.id}`)
      .set(ifMatch(cancelled.body.version))
      .send({ notes: 'x' });
    expect(editCancelled.status).toBe(409);

    // The database refuses changes to final appointments.
    await expect(
      withAdmin((c) => c.query(`UPDATE app.appointments SET notes = 'changed' WHERE id = $1`, [a.id])),
    ).rejects.toThrow();

    const actions = await withAdmin(async (c) =>
      (
        await c.query<{ action: string }>(
          `SELECT action FROM audit.events WHERE resource_type = 'appointment' AND resource_id = ANY($1) ORDER BY occurred_at`,
          [[a.id, moved.body.id]],
        )
      ).rows.map((r) => r.action),
    );
    expect(actions).toEqual(
      expect.arrayContaining([
        'appointment.booked',
        'appointment.rescheduled',
        'appointment.updated',
        'appointment.cancelled',
      ]),
    );
  });

  it('marks no-shows by hand and by the job, and undoes them on the day', async () => {
    const [p1, p2] = await Promise.all([patient(), patient()]);
    const early = await booked(p1.id, at(0, '11:00'));
    const notYet = await api().post(`/api/v1/appointments/${early.id}/no-show`).set(ifMatch(early.version));
    expect(notYet.status).toBe(409);

    // Move both appointments into the past (outside the doctor's session) so the rules apply now.
    const a2 = await booked(p2.id, at(0, '11:15'));
    await withAdmin((c) =>
      c.query(
        `UPDATE app.appointments SET starts_at = now() - interval '30 minutes', ends_at = now() - interval '15 minutes'
         WHERE id = ANY($1)`,
        [[early.id, a2.id]],
      ),
    );
    const manual = await api().post(`/api/v1/appointments/${early.id}/no-show`).set(ifMatch(early.version));
    expect(manual.status).toBe(200);
    expect(manual.body.status).toBe('no_show');
    const undo = await api()
      .post(`/api/v1/appointments/${early.id}/undo-no-show`)
      .set(ifMatch(manual.body.version));
    expect(undo.status).toBe(200);
    expect(undo.body).toMatchObject({ status: 'booked', noShowAt: null });

    const svc = t.app.get(AppointmentsService);
    // Within the grace period nothing happens.
    expect(await tx<number>(tenant.id, (db) => svc.markNoShows(db, tenant.id, new Date()))).toBe(0);
    const marked = await tx<number>(tenant.id, (db) =>
      svc.markNoShows(db, tenant.id, new Date(Date.now() + 2 * 3_600_000)),
    );
    expect(marked).toBe(2);
    expect((await api().get(`/api/v1/appointments/${a2.id}`)).body.status).toBe('no_show');
  });
});

describe('AC-03 doctor leave and blocks', () => {
  it('lists affected appointments without cancelling them and blocks new bookings', async () => {
    const p = await patient();
    const a = await booked(p.id, at(3, '09:00'));
    const res = await api()
      .post('/api/v1/doctor-leaves')
      .send({
        doctorId: doctor.membershipId,
        branchId: tenant.branchId,
        kind: 'leave',
        startsAt: at(3, '08:30'),
        endsAt: at(3, '10:00'),
        reason: 'Conference',
      });
    expect(res.status).toBe(201);
    expect(res.body.leave).toMatchObject({ kind: 'leave', status: 'active', reason: 'Conference' });
    expect(res.body.affected.map((x: { id: string }) => x.id)).toEqual([a.id]);
    expect((await api().get(`/api/v1/appointments/${a.id}`)).body.status).toBe('booked');

    const blocked = await book((await patient()).id, at(3, '09:15'));
    expect(blocked.status).toBe(422);
    expect(blocked.body.errors[0].code).toBe('leave');
    const day = (
      await api()
        .get('/api/v1/schedule/day')
        .query({ branchId: tenant.branchId, date: localDay(3), doctorId: doctor.membershipId })
    ).body.doctors[0];
    expect(day.leaves).toHaveLength(1);
    expect(
      day.slots.find((s: { startsAt: string }) => same(s.startsAt, at(3, '09:15'))).unavailableReason,
    ).toBe('leave');

    const block = await api()
      .post('/api/v1/doctor-leaves')
      .send({
        doctorId: doctor.membershipId,
        kind: 'block',
        startsAt: at(3, '11:00'),
        endsAt: at(3, '11:30'),
        reason: 'Ward round',
      });
    expect(block.status).toBe(201);
    expect((await book((await patient()).id, at(3, '11:15'))).body.errors[0].code).toBe('block');

    const nurse = await addUser(t, tenant.id, [
      { roleKey: 'nurse', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    expect(
      (
        await nurse.agent.post('/api/v1/doctor-leaves').send({
          doctorId: doctor.membershipId,
          kind: 'block',
          startsAt: at(3, '11:30'),
          endsAt: at(3, '11:45'),
          reason: 'x',
        })
      ).status,
    ).toBe(403);

    const cancel = await api()
      .post(`/api/v1/doctor-leaves/${res.body.leave.id}/cancel`)
      .set(ifMatch(res.body.leave.version));
    expect(cancel.status).toBe(200);
    expect(cancel.body.status).toBe('cancelled');
    expect((await book((await patient()).id, at(3, '09:15'))).status).toBe(201);
    const list = await api().get('/api/v1/doctor-leaves').query({ doctorId: doctor.membershipId });
    expect(list.body.data.map((l: { id: string }) => l.id)).toEqual([block.body.leave.id]);
  });
});

describe('AC-04 check-in, tokens and queue', () => {
  it('issues tokens per doctor and day, orders the queue and records queue actions', async () => {
    const [p1, p2, p3, p4] = await Promise.all([patient(), patient(), patient(), patient()]);
    const a1 = await booked(p1.id, at(0, '08:00'));
    const a2 = await booked(p2.id, at(0, '08:15'));
    const future = await booked(p4.id, at(1, '11:45'));
    const notToday = await api().post(`/api/v1/appointments/${future.id}/check-in`).set(ifMatch(1)).send({});
    expect(notToday.status).toBe(409);

    const c2 = await api().post(`/api/v1/appointments/${a2.id}/check-in`).set(ifMatch(a2.version)).send({});
    expect(c2.status).toBe(200);
    expect(c2.body).toMatchObject({ status: 'checked_in', token: { number: 1, status: 'waiting' } });
    const walk = await api()
      .post('/api/v1/queue/walk-in')
      .send({ branchId: tenant.branchId, doctorId: doctor.membershipId, patientId: p3.id });
    expect(walk.status).toBe(201);
    expect(walk.body).toMatchObject({ token: 2, source: 'walk_in', status: 'waiting' });
    const walkAgain = await api()
      .post('/api/v1/queue/walk-in')
      .send({ branchId: tenant.branchId, doctorId: doctor.membershipId, patientId: p3.id });
    expect(walkAgain.status).toBe(409);
    expect(walkAgain.body.code).toBe('already_in_queue');
    const c1 = await api().post(`/api/v1/appointments/${a1.id}/check-in`).set(ifMatch(a1.version)).send({});
    expect(c1.body.token.number).toBe(3);
    const twice = await api()
      .post(`/api/v1/appointments/${a1.id}/check-in`)
      .set(ifMatch(c1.body.version))
      .send({});
    expect(twice.status).toBe(409);

    const queue = async () =>
      (await api().get('/api/v1/queue').query({ branchId: tenant.branchId, doctorId: doctor.membershipId }))
        .body as {
        date: string;
        order: string;
        data: { token: number; position: number | null; id: string; encounterId: string | null }[];
      };
    const byPosition = (q: Awaited<ReturnType<typeof queue>>) =>
      [...q.data]
        .filter((e) => e.position !== null)
        .sort((x, y) => x.position! - y.position!)
        .map((e) => e.token);
    const arrival = await queue();
    expect(arrival).toMatchObject({ date: localDay(0), order: 'arrival' });
    expect(byPosition(arrival)).toEqual([1, 2, 3]);

    await setting('queue.order', 'appointments_first');
    expect(byPosition(await queue())).toEqual([3, 1, 2]);

    // Priority with a reason goes first.
    const p5 = await patient();
    const urgent = await api()
      .post('/api/v1/queue/walk-in')
      .send({
        branchId: tenant.branchId,
        doctorId: doctor.membershipId,
        patientId: p5.id,
        priority: { reason: 'Elderly, unwell' },
      });
    expect(urgent.body).toMatchObject({ priority: true, priorityReason: 'Elderly, unwell', position: 1 });
    expect(byPosition(await queue())).toEqual([4, 3, 1, 2]);

    const id = (await queue()).data.find((e) => e.token === 4)!.id;
    const call = await api().post(`/api/v1/queue/${id}/call`);
    expect(call.body).toMatchObject({ status: 'called', callCount: 1, position: null });
    expect((await api().post(`/api/v1/queue/${id}/call`)).body.callCount).toBe(2);
    expect((await api().post(`/api/v1/queue/${id}/left`)).body.status).toBe('left');
    expect((await api().post(`/api/v1/queue/${id}/return`)).body.status).toBe('waiting');
    await api().post(`/api/v1/queue/${id}/call`);
    // Phase 09: every token has a visit, and "seen" comes from completing the visit.
    expect((await queue()).data.find((e) => e.token === 4)!.encounterId).toEqual(expect.any(String));
    const done = await api().post(`/api/v1/queue/${id}/complete`);
    expect(done.status).toBe(409);
    expect(done.body.detail).toMatch(/completes the visit/);

    // Tokens restart for another doctor.
    const other = await api()
      .post('/api/v1/queue/walk-in')
      .send({ branchId: tenant.branchId, doctorId: doctor2.membershipId, patientId: p1.id });
    expect(other.body.token).toBe(1);
  });
});

describe('AC-05 waitlist', () => {
  it('matches the doctor or the doctor’s departments and closes on booking', async () => {
    const dept = await api()
      .post('/api/v1/departments')
      .send({ branchId: tenant.branchId, code: `W${word()}`.slice(0, 10), name: 'Waitlist OPD' });
    expect(dept.status).toBe(201);
    const profile = await api().get(`/api/v1/doctors/${doctor2.membershipId}`);
    const put = await api()
      .put(`/api/v1/doctors/${doctor2.membershipId}/profile`)
      .set(ifMatch(profile.body.profile.version))
      .send({
        registrationCouncil: 'State Medical Council',
        registrationNumber: `R${word()}`,
        departmentIds: [dept.body.id],
      });
    expect(put.status).toBe(200);

    const [p1, p2] = await Promise.all([patient(), patient()]);
    const byDoctor = await api()
      .post('/api/v1/waitlist')
      .send({
        branchId: tenant.branchId,
        doctorId: doctor2.membershipId,
        patientId: p1.id,
        earliestDate: localDay(4),
        latestDate: localDay(6),
      });
    expect(byDoctor.status).toBe(201);
    const byDept = await api()
      .post('/api/v1/waitlist')
      .send({
        branchId: tenant.branchId,
        departmentId: dept.body.id,
        patientId: p2.id,
        earliestDate: localDay(5),
        latestDate: localDay(8),
      });
    expect(byDept.status).toBe(201);
    const bad = await api()
      .post('/api/v1/waitlist')
      .send({
        branchId: tenant.branchId,
        patientId: p2.id,
        earliestDate: localDay(5),
        latestDate: localDay(4),
      });
    expect(bad.status).toBe(422);

    const match = async (date: string) =>
      (
        await api()
          .get('/api/v1/waitlist')
          .query({ branchId: tenant.branchId, doctorId: doctor2.membershipId, date })
      ).body.data.map((w: { id: string }) => w.id);
    expect(await match(localDay(4))).toEqual([byDoctor.body.id]);
    expect((await match(localDay(5))).sort()).toEqual([byDoctor.body.id, byDept.body.id].sort());
    expect(await match(localDay(7))).toEqual([byDept.body.id]);
    expect(await match(localDay(9))).toEqual([]);

    const a = await book(p2.id, at(5, '08:00'), {
      doctorId: doctor2.membershipId,
      waitlistEntryId: byDept.body.id,
    });
    expect(a.status).toBe(201);
    const closed = (
      await api().get('/api/v1/waitlist').query({ branchId: tenant.branchId, status: 'booked' })
    ).body.data.find((w: { id: string }) => w.id === byDept.body.id);
    expect(closed).toMatchObject({ status: 'booked', appointmentId: a.body.id });

    const cancelled = await api()
      .post(`/api/v1/waitlist/${byDoctor.body.id}/cancel`)
      .set(ifMatch(byDoctor.body.version))
      .send({ reason: 'Booked elsewhere' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toMatchObject({ status: 'cancelled', closeReason: 'Booked elsewhere' });
  });
});

describe('AC-06 notifications', () => {
  it('emails booking, reschedule and cancellation; reminders follow the appointment', async () => {
    const email = uniqueEmail('patient');
    const p = await patient({ email });
    const a = await booked(p.id, at(4, '08:00'));
    let rows = await notificationRows(a.id);
    expect(rows.map((r) => [r.template, r.status])).toEqual([
      ['appointment.booked', 'pending'],
      ['appointment.reminder', 'pending'],
    ]);
    await dispatch();
    expect(mailTo(email)).toHaveLength(1);
    expect(mailTo(email)[0]!.subject).toContain(a.number);
    expect(mailTo(email)[0]!.text).not.toContain('/manage#t=');

    const cancelled = await api()
      .post(`/api/v1/appointments/${a.id}/cancel`)
      .set(ifMatch(a.version))
      .send({ reason: 'Clinic closed' });
    expect(cancelled.status).toBe(200);
    rows = await notificationRows(a.id);
    expect(rows.find((r) => r.template === 'appointment.reminder')!.status).toBe('cancelled');
    await dispatch();
    expect(mailTo(email).map((m) => m.subject)).toEqual([
      expect.stringContaining(a.number),
      expect.stringContaining(a.number),
    ]);
    expect(mailTo(email)[1]!.text).toContain('has been cancelled');

    const log = await api().get('/api/v1/notifications');
    expect(log.status).toBe(200);
    const entry = log.body.data.find((n: { resourceId: string }) => n.resourceId === a.id);
    expect(entry.recipient).toMatch(/^p\*\*\*@example\.test$/);
  });

  it('respects opt-outs, skips unconfigured channels and stops reminders at the quota (R8-6)', async () => {
    const optedOut = await patient({ email: uniqueEmail('optout') });
    const upd = await api()
      .patch(`/api/v1/patients/${optedOut.id}`)
      .set(ifMatch(optedOut.version))
      .send({ communicationOptOuts: ['email'] });
    expect(upd.status).toBe(200);
    expect(upd.body.communicationOptOuts).toEqual(['email']);
    const quiet = await booked(optedOut.id, at(4, '08:15'));
    expect(await notificationRows(quiet.id)).toEqual([]);

    await tx(tenant.id, (db) =>
      t.app.get(NotificationService).enqueue(db, tenant.id, {
        channel: 'sms',
        template: 'appointment.booked',
        recipient: '+919800000001',
        resourceType: 'appointment',
        resourceId: quiet.id,
        essential: true,
        dedupeKey: `test:sms:${quiet.id}`,
      }),
    );
    await dispatch();
    expect(await notificationRows(quiet.id)).toEqual([
      expect.objectContaining({ channel: 'sms', status: 'skipped', skip_reason: 'channel_not_configured' }),
    ]);

    const email = uniqueEmail('quota');
    const p = await patient({ email });
    const a = await booked(p.id, at(4, '08:30'));
    const used = await withAdmin(async (c) =>
      Number(
        (
          await c.query(
            `SELECT coalesce(sum(value), 0) AS v FROM platform.usage_counters WHERE tenant_id = $1 AND metric = 'email_monthly'`,
            [tenant.id],
          )
        ).rows[0].v,
      ),
    );
    await setLimit(tenant.id, 'email_monthly', used);
    try {
      // Essential messages still go; the reminder (due the day before) is skipped.
      await dispatch(new Date(new Date(at(4, '08:30')).getTime() - 23 * 3_600_000));
      const rows = await notificationRows(a.id);
      expect(rows.find((r) => r.template === 'appointment.booked')!.status).toBe('sent');
      expect(rows.find((r) => r.template === 'appointment.reminder')).toMatchObject({
        status: 'skipped',
        skip_reason: 'quota_exhausted',
      });
      expect(mailTo(email)).toHaveLength(1);
    } finally {
      await setLimit(tenant.id, 'email_monthly', null);
    }
  });
});

describe('AC-07 public booking page', () => {
  let onlineDoctor: Doctor;
  const book = (body: Record<string, unknown>) =>
    t.anonymous().post(`/api/v1/public/booking/${slug}/appointments`).send(body);

  async function verifiedToken(email: string) {
    expect(
      (await t.anonymous().post(`/api/v1/public/booking/${slug}/email-code`).send({ email })).status,
    ).toBe(202);
    const code = mailTo(email)
      .at(-1)!
      .subject.match(/(\d{6})/)![1]!;
    const wrong = await t
      .anonymous()
      .post(`/api/v1/public/booking/${slug}/email-code/verify`)
      .send({ email, code: code === '000000' ? '111111' : '000000' });
    expect(wrong.status).toBe(422);
    const ok = await t
      .anonymous()
      .post(`/api/v1/public/booking/${slug}/email-code/verify`)
      .send({ email, code });
    expect(ok.status).toBe(200);
    return ok.body.bookingToken as string;
  }

  it('is off until the branch enables it and the doctor opts in (R8-2)', async () => {
    const link = await api().get('/api/v1/schedule/online-booking-link');
    expect(link.body).toEqual({ url: `http://localhost:5175/${slug}`, featureEnabled: true });
    const info = await t.anonymous().get(`/api/v1/public/booking/${slug}`);
    expect(info.status).toBe(200);
    expect(info.body).toMatchObject({ branches: [], doctors: [] });
    onlineDoctor = await setupDoctor(tenant.id, tenant.branchId, { online: true });
    const closed = await t
      .anonymous()
      .get(`/api/v1/public/booking/${slug}/slots`)
      .query({ branchId: tenant.branchId, doctorId: onlineDoctor.membershipId, date: localDay(1) });
    expect(closed.status).toBe(404);

    await setting('booking.onlineEnabled', true);
    const open = (await t.anonymous().get(`/api/v1/public/booking/${slug}`)).body;
    expect(open.branches.map((b: { id: string }) => b.id)).toEqual([tenant.branchId]);
    expect(open.doctors.map((d: { id: string }) => d.id)).toEqual([onlineDoctor.membershipId]);
    expect(JSON.stringify(open)).not.toContain('@');
    const notOptedIn = await t
      .anonymous()
      .get(`/api/v1/public/booking/${slug}/slots`)
      .query({ branchId: tenant.branchId, doctorId: doctor.membershipId, date: localDay(1) });
    expect(notOptedIn.status).toBe(404);
  });

  it('books with a verified email, shows only availability and is managed with the emailed link', async () => {
    const desk = await patient();
    const taken = await api()
      .post('/api/v1/appointments')
      .send({
        branchId: tenant.branchId,
        doctorId: onlineDoctor.membershipId,
        patientId: desk.id,
        startsAt: at(1, '08:00'),
      });
    expect(taken.status).toBe(201);
    const slots = await t
      .anonymous()
      .get(`/api/v1/public/booking/${slug}/slots`)
      .query({ branchId: tenant.branchId, doctorId: onlineDoctor.membershipId, date: localDay(1) });
    expect(slots.status).toBe(200);
    expect(slots.body.timeZone).toBe(TZ);
    expect(Object.keys(slots.body.slots[0]).sort()).toEqual(['available', 'startsAt']);
    expect(slots.body.slots[0].available).toBe(false);
    expect(slots.body.slots[1].available).toBe(true);
    expect(JSON.stringify(slots.body)).not.toContain(desk.name);

    const email = uniqueEmail('online');
    const unverified = await book({
      bookingToken: 'x'.repeat(40),
      branchId: tenant.branchId,
      doctorId: onlineDoctor.membershipId,
      startsAt: at(1, '08:15'),
      name: 'Online Person',
      sex: 'male',
      birthYear: 1985,
    });
    expect(unverified.status).toBe(401);

    const bookingToken = await verifiedToken(email);
    const body = {
      bookingToken,
      branchId: tenant.branchId,
      doctorId: onlineDoctor.membershipId,
      name: 'Online Person',
      sex: 'male',
      birthYear: 1985,
      mobile: '9876500000',
    };
    expect((await book({ ...body, startsAt: at(1, '08:00') })).body.code).toBe('slot_full');
    const tooSoon = await book({ ...body, startsAt: at(0, '08:00') });
    expect(tooSoon.status).toBe(422);
    const res = await book({ ...body, startsAt: at(1, '08:15') });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'booked',
      name: 'Online Person',
      canCancel: true,
      timeZone: TZ,
    });
    expect(res.body.manageToken).toBeTruthy();

    const staffView = (
      await api()
        .get('/api/v1/appointments')
        .query({ branchId: tenant.branchId, doctorId: onlineDoctor.membershipId })
    ).body.data.find((x: { number: string }) => x.number === res.body.number);
    expect(staffView).toMatchObject({
      source: 'online',
      patient: null,
      requester: { name: 'Online Person', email, birthYear: 1985, mobile: '+919876500000' },
    });
    const actor = await withAdmin(
      async (c) =>
        (
          await c.query(
            `SELECT actor_type FROM audit.events WHERE resource_id = $1 AND action = 'appointment.booked'`,
            [staffView.id],
          )
        ).rows[0],
    );
    expect(actor.actor_type).toBe('patient');

    await dispatch();
    const confirmation = mailTo(email).at(-1)!;
    expect(confirmation.subject).toContain(res.body.number);
    expect(confirmation.text).toContain('/manage#t=');

    const manageHeaders = { 'x-booking-manage-token': res.body.manageToken };
    const view = await t.anonymous().get('/api/v1/public/booking/manage').set(manageHeaders);
    expect(view.status).toBe(200);
    expect(view.body).toMatchObject({ number: res.body.number, status: 'booked' });
    expect((await t.anonymous().get('/api/v1/public/booking/manage')).status).toBe(401);

    // Reception reschedules; the manage link follows to the new appointment.
    const moved = await api()
      .post(`/api/v1/appointments/${staffView.id}/reschedule`)
      .set(ifMatch(staffView.version))
      .send({ startsAt: at(1, '09:00') });
    expect(moved.status).toBe(200);
    const followed = await t.anonymous().get('/api/v1/public/booking/manage').set(manageHeaders);
    expect(followed.body.number).toBe(moved.body.number);

    const cancel = await t
      .anonymous()
      .post('/api/v1/public/booking/manage/cancel')
      .set(manageHeaders)
      .send({ reason: 'Feeling better' });
    expect(cancel.status).toBe(200);
    expect(cancel.body).toMatchObject({ status: 'cancelled', canCancel: false });
    const after = (await api().get(`/api/v1/appointments/${moved.body.id}`)).body;
    expect(after).toMatchObject({
      status: 'cancelled',
      cancelledByPatient: true,
      cancelReason: 'Feeling better',
    });
  });

  it('links an online booking to a registered patient before check-in (R8-1)', async () => {
    await setting('booking.autoConfirm', false);
    const email = uniqueEmail('request');
    const bookingToken = await verifiedToken(email);
    const res = await book({
      bookingToken,
      branchId: tenant.branchId,
      doctorId: onlineDoctor.membershipId,
      startsAt: at(0, '11:45'),
      name: 'Walk Up',
      sex: 'female',
      birthYear: 1990,
    });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('requested');
    const appt = (
      await api().get('/api/v1/appointments').query({ branchId: tenant.branchId, status: 'requested' })
    ).body.data.find((x: { number: string }) => x.number === res.body.number);

    const confirm = await api().post(`/api/v1/appointments/${appt.id}/confirm`).set(ifMatch(appt.version));
    expect(confirm.status).toBe(200);
    expect(confirm.body.status).toBe('booked');
    const noPatient = await api()
      .post(`/api/v1/appointments/${appt.id}/check-in`)
      .set(ifMatch(confirm.body.version))
      .send({});
    expect(noPatient.status).toBe(409);

    const p = await patient({ name: 'Walk Up', sex: 'female' });
    const linked = await api()
      .post(`/api/v1/appointments/${appt.id}/link-patient`)
      .set(ifMatch(confirm.body.version))
      .send({ patientId: p.id });
    expect(linked.status).toBe(200);
    expect(linked.body.patient.id).toBe(p.id);
    const checkedIn = await api()
      .post(`/api/v1/appointments/${appt.id}/check-in`)
      .set(ifMatch(linked.body.version))
      .send({});
    expect(checkedIn.status).toBe(200);
    expect(checkedIn.body.token.number).toBeGreaterThan(0);

    // A request can be rejected with a reason.
    const token2 = await verifiedToken(email);
    const second = await book({
      bookingToken: token2,
      branchId: tenant.branchId,
      doctorId: onlineDoctor.membershipId,
      startsAt: at(2, '10:00'),
      name: 'Walk Up',
      sex: 'female',
      birthYear: 1990,
    });
    expect(second.status).toBe(201);
    const req2 = (
      await api().get('/api/v1/appointments').query({ branchId: tenant.branchId, status: 'requested' })
    ).body.data.find((x: { number: string }) => x.number === second.body.number);
    const rejected = await api()
      .post(`/api/v1/appointments/${req2.id}/reject`)
      .set(ifMatch(req2.version))
      .send({ reason: 'Doctor unavailable' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.status).toBe('cancelled');
  });

  it('limits active bookings per contact and refuses bookings on read-only subscriptions', async () => {
    const res = await api()
      .put('/api/v1/settings/booking.maxActivePerContact')
      .send({ scopeType: 'organization', value: 1 });
    expect(res.status).toBe(200);
    const email = uniqueEmail('limit');
    const base = {
      bookingToken: await verifiedToken(email),
      branchId: tenant.branchId,
      doctorId: onlineDoctor.membershipId,
      name: 'Limit Person',
      sex: 'other',
      birthYear: 1970,
    };
    expect((await book({ ...base, startsAt: at(2, '08:00') })).status).toBe(201);
    const second = await book({ ...base, startsAt: at(3, '08:00') });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('too_many_bookings');

    const keep = await booked((await patient()).id, at(5, '11:00'));
    const p2 = await patient();
    const redis = t.app.get<Redis>(REDIS);
    await redis.set(`subscription-status:${tenant.id}`, 'expired', 'EX', 60);
    try {
      expect((await t.anonymous().get(`/api/v1/public/booking/${slug}`)).status).toBe(200);
      const code = await t
        .anonymous()
        .post(`/api/v1/public/booking/${slug}/email-code`)
        .send({ email: uniqueEmail('ro') });
      expect(code.status).toBe(409);
      expect(code.body.code).toBe('booking_unavailable');
      // AP-11: staff cannot book, but care goes on (cancellation, walk-in).
      const refused = await api()
        .post('/api/v1/appointments')
        .send({
          branchId: tenant.branchId,
          doctorId: doctor.membershipId,
          patientId: p2.id,
          startsAt: at(5, '11:15'),
        });
      expect(refused.body.type).toBe('/problems/subscription-restricted');
      const cancelled = await api()
        .post(`/api/v1/appointments/${keep.id}/cancel`)
        .set(ifMatch(keep.version))
        .send({ reason: 'Clinic closed that day' });
      expect(cancelled.status).toBe(200);
      const walkIn = await api()
        .post('/api/v1/queue/walk-in')
        .send({ branchId: tenant.branchId, doctorId: doctor2.membershipId, patientId: p2.id });
      expect(walkIn.status).toBe(201);
    } finally {
      await redis.del(`subscription-status:${tenant.id}`);
    }
    expect((await t.anonymous().get('/api/v1/public/booking/no-such-clinic')).status).toBe(404);
  });
});

describe('AC-08 permissions, isolation, merge and timeline', () => {
  it('lets each role do only its part', async () => {
    const billing = await addUser(t, tenant.id, [
      { roleKey: 'billing_executive', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    const reception = await addUser(t, tenant.id, [
      { roleKey: 'receptionist', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    const p = await patient();
    expect(
      (await billing.agent.get('/api/v1/appointments').query({ branchId: tenant.branchId })).status,
    ).toBe(200);
    expect((await book(p.id, at(6, '08:00'), {}, billing.agent)).status).toBe(403);
    expect((await billing.agent.get('/api/v1/notifications')).status).toBe(403);
    const r = await book(p.id, at(6, '08:00'), {}, reception.agent);
    expect(r.status).toBe(201);
    expect((await reception.agent.get('/api/v1/notifications')).status).toBe(403);
    expect((await doctor.agent.get(`/api/v1/appointments/${r.body.id}`)).status).toBe(200);
  });

  it('keeps tenants apart', async () => {
    const other = await registerTenant(t);
    const p = await patient();
    const a = await booked(p.id, at(6, '08:30'));
    const asOther = t.tenant(other.id);
    expect((await asOther.get(`/api/v1/appointments/${a.id}`)).status).toBe(404);
    // A branch of another organization does not exist for this one.
    expect((await asOther.get('/api/v1/appointments').query({ branchId: tenant.branchId })).status).toBe(422);
    const theirs = await asOther.get('/api/v1/appointments').query({ branchId: other.branchId });
    expect(theirs.body.data).toEqual([]);
    expect((await asOther.get('/api/v1/notifications')).body.data).toEqual([]);
  });

  it('moves appointments, tokens and waitlist entries with a merge and shows them on the timeline', async () => {
    const survivor = await patient();
    const dup = await patient();
    const a = await booked(dup.id, at(0, '10:00'));
    await api().post(`/api/v1/appointments/${a.id}/check-in`).set(ifMatch(a.version)).send({});
    const w = await api()
      .post('/api/v1/waitlist')
      .send({
        branchId: tenant.branchId,
        doctorId: doctor.membershipId,
        patientId: dup.id,
        earliestDate: localDay(7),
        latestDate: localDay(8),
      });
    expect(w.status).toBe(201);
    const merge = await api()
      .post('/api/v1/patient-merges')
      .send({ survivorId: survivor.id, mergedId: dup.id, reason: 'Registered twice' });
    expect(merge.status).toBe(201);
    expect(merge.body.moved).toMatchObject({ appointments: 1, queue_entries: 1, waitlist_entries: 1 });

    const list = await api().get('/api/v1/appointments').query({ patientId: survivor.id });
    expect(list.body.data.map((x: { id: string }) => x.id)).toEqual([a.id]);
    const queue = (await api().get('/api/v1/queue').query({ branchId: tenant.branchId })).body.data;
    expect(queue.find((e: { appointmentId: string | null }) => e.appointmentId === a.id).patient.id).toBe(
      survivor.id,
    );

    const timeline = (await api().get(`/api/v1/patients/${survivor.id}/timeline`)).body.data as {
      action: string;
    }[];
    expect(timeline.map((e) => e.action)).toEqual(
      expect.arrayContaining(['appointment.booked', 'appointment.checked_in', 'queue.token_issued']),
    );
  });
});
