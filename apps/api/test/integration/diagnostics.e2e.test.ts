import { writeFileSync } from 'node:fs';
import type Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PatientLinkRegistry } from '../../src/modules/patients';
import { NotificationService } from '../../src/platform/notifications';
import { REDIS } from '../../src/platform/redis/redis.module';
import {
  addUser,
  Agent,
  createTestApp,
  ifMatch,
  registerTenant,
  RegisteredTenant,
  tenantInput,
  TestApp,
  withAdmin,
} from '../helpers/app';

/**
 * Phase 12 acceptance (docs/phases/PHASE_12_LABORATORY_RADIOLOGY.md, AC-01…AC-09). Numbers in the definitions are
 * sample values for the test only; no clinical content is shipped.
 */

let t: TestApp;
let tenant: RegisteredTenant;
const api = () => t.tenant(tenant.id);

const word = () =>
  Array.from({ length: 7 }, (_, i) =>
    String.fromCharCode((i ? 97 : 65) + Math.floor(Math.random() * 26)),
  ).join('');
const PDF = Buffer.from('%PDF-1.7\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');

let doctor: { membershipId: string; email: string; agent: Agent };
let reception: Agent;
let billing: Agent;
let nurse: Agent;
let tech: Agent;
let pathologist: Agent;
let radiologist: Agent;
let radTech: Agent;
const m: Record<string, { id: string }> = {};

type Order = { id: string; number: string; status: string; version: number; [k: string]: unknown };
type Result = {
  id: string;
  status: string;
  version: number;
  versionNumber: number;
  hasCritical: boolean;
  hasAbnormal: boolean;
  content: {
    kind: string;
    values?: { code: string; flag: string | null; delta: unknown }[];
    [k: string]: unknown;
  };
  [k: string]: unknown;
};

async function ok(res: { status: number; body: unknown }, status: number, what: string) {
  if (res.status !== status) throw new Error(`${what} ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as never;
}
const create = async (as: Agent, path: string, body: Record<string, unknown>, status = 201) =>
  ok(await as.post(path).send(body), status, path);
const master = async (resource: string, body: Record<string, unknown>) =>
  (await create(api(), `/api/v1/masters/${resource}`, body)) as { id: string };

async function setting(key: string, value: unknown) {
  const current = await api()
    .get('/api/v1/settings')
    .query({ scopeType: 'branch', scopeId: tenant.branchId });
  const existing = current.body.data?.find(
    (s: { key: string; source: string }) => s.key === key && s.source === 'branch',
  );
  const req = api().put(`/api/v1/settings/${key}`);
  if (existing) req.set(ifMatch(existing.overrideVersion));
  await ok(await req.send({ scopeType: 'branch', scopeId: tenant.branchId, value }), 200, `setting ${key}`);
}

async function patient(extra: Record<string, unknown> = {}) {
  return (await create(api(), '/api/v1/patients', {
    branchId: tenant.branchId,
    name: `${word()} ${word()}`,
    sex: 'female',
    ageYears: 40,
    ...extra,
  })) as { id: string; version: number };
}

/** A walk-in visit with the doctor (not started) and orders placed by the desk "as advised". */
async function visitWith(services: string[], patientId?: string) {
  const p = patientId ?? (await patient()).id;
  const res = await reception
    .post('/api/v1/queue/walk-in')
    .send({ branchId: tenant.branchId, doctorId: doctor.membershipId, patientId: p });
  const id = ((await ok(res, 201, 'walk-in')) as { encounterId: string }).encounterId;
  const orders = (
    (await create(reception, `/api/v1/visits/${id}/orders`, {
      items: services.map((serviceId) => ({ serviceId })),
    })) as { data: Order[] }
  ).data;
  return { id, patientId: p, orders };
}

const order = async (id: string) =>
  ((await api().get(`/api/v1/orders/${id}/result-form`)).body as { order: Order }).order;
const collect = (as: Agent, orderIds: string[]) => as.post('/api/v1/lab/collect').send({ orderIds });
const receive = async (as: Agent, sp: { id: string; version: number }) =>
  as.post(`/api/v1/specimens/${sp.id}/receive`).set(ifMatch(sp.version));

beforeAll(async () => {
  t = await createTestApp();
  tenant = await registerTenant(t, tenantInput());
  const hours = await api()
    .put(`/api/v1/branches/${tenant.branchId}/hours`)
    .send({
      sessions: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt: '00:00', closesAt: '23:59' })),
    });
  await ok(hours, 200, 'hours');
  const d = await addUser(
    t,
    tenant.id,
    [{ roleKey: 'doctor', scopeType: 'branch', scopeId: tenant.branchId }],
    {
      isPrescriber: true,
    },
  );
  await ok(
    await api()
      .put(`/api/v1/doctors/${d.membershipId}/profile`)
      .send({
        registrationCouncil: 'State Medical Council',
        registrationNumber: `R${word()}`,
        qualifications: 'MBBS',
      }),
    200,
    'profile',
  );
  await ok(
    await api()
      .put(`/api/v1/doctors/${d.membershipId}/availability`)
      .send({
        rows: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
          branchId: tenant.branchId,
          weekday,
          startsAt: '00:00',
          endsAt: '23:45',
          slotMinutes: 15,
          validFrom: new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10),
        })),
      }),
    200,
    'availability',
  );
  doctor = { membershipId: d.membershipId, email: d.email, agent: d.agent };
  const role = async (roleKey: string) =>
    (await addUser(t, tenant.id, [{ roleKey, scopeType: 'branch', scopeId: tenant.branchId }])).agent;
  reception = await role('receptionist');
  billing = await role('billing_executive');
  nurse = await role('nurse');
  tech = await role('lab_technician');
  pathologist = await role('pathologist');
  radiologist = await role('radiologist');
  radTech = await role('radiology_technician');

  const tax = await master('tax-codes', { code: `G${word()}`, name: 'Exempt', rateBp: 0, sacHsn: '999311' });
  const cat = await master('service-categories', { code: `C${word()}`, name: 'Investigations' });
  const service = (code: string, name: string, kind: string, extra: Record<string, unknown> = {}) =>
    master('services', {
      code: `${code}${word()}`,
      name,
      kind,
      categoryId: cat.id,
      taxCodeId: tax.id,
      ...extra,
    });
  m.cbc = await service('CBC', 'Blood panel', 'lab', { turnaroundHours: 4 });
  m.urine = await service('UR', 'Urine test', 'lab', {
    sampleType: 'Urine',
    resultUnit: 'mg/dL',
    referenceRange: 'per laboratory',
  });
  m.vitd = await service('VD', 'Send-out test', 'lab', { sampleType: 'Serum' });
  m.xray = await service('XR', 'X-ray chest', 'radiology');
});

afterAll(async () => t.close());

const LAB_DEF = {
  kind: 'lab',
  sampleType: 'Blood',
  container: 'EDTA tube',
  method: 'Analyzer',
  parameters: [
    {
      code: 'P1',
      name: 'Parameter one',
      type: 'numeric',
      unit: 'g/dL',
      decimals: 1,
      ranges: [
        { sex: 'female', low: 12, high: 15 },
        { sex: 'any', low: 13, high: 17 },
      ],
      criticalLow: 7,
      criticalHigh: 20,
      deltaPercent: 25,
    },
    { code: 'P2', name: 'Parameter two', type: 'numeric', unit: '10^3/µL', ranges: [{ low: 4, high: 11 }] },
    {
      code: 'P3',
      name: 'Parameter three',
      type: 'choice',
      choices: ['Absent', 'Present'],
      ranges: [{ text: 'Absent' }],
    },
  ],
};

describe('AC-01 definitions', () => {
  it('drafts, validates, publishes and versions lab and radiology definitions', async () => {
    expect((await tech.post(`/api/v1/services/${m.cbc!.id}/investigation-definitions`)).status).toBe(403);
    const draft = await create(pathologist, `/api/v1/services/${m.cbc!.id}/investigation-definitions`, {});
    expect(draft).toMatchObject({ number: 1, status: 'draft', kind: 'lab' });
    // Starts from the service fields (free-text fallback).
    expect((draft as { definition: { parameters: { code: string }[] } }).definition.parameters[0]!.code).toBe(
      'RESULT',
    );
    expect(
      (await pathologist.post(`/api/v1/services/${m.cbc!.id}/investigation-definitions`)).body.code,
    ).toBe('draft_exists');
    const bad = await pathologist
      .put(`/api/v1/investigation-definitions/${(draft as Order).id}`)
      .set(ifMatch((draft as Order).version))
      .send({ definition: { ...LAB_DEF, parameters: [{ code: 'X', name: 'x', type: 'choice' }] } });
    expect(bad.status).toBe(422);
    const kindMismatch = await pathologist
      .put(`/api/v1/investigation-definitions/${(draft as Order).id}`)
      .set(ifMatch((draft as Order).version))
      .send({ definition: { kind: 'radiology', sections: [{ key: 'findings', label: 'Findings' }] } });
    expect(kindMismatch.body.errors?.[0]?.code ?? kindMismatch.body.code).toBeDefined();
    expect(kindMismatch.status).toBe(422);
    const saved = (await ok(
      await pathologist
        .put(`/api/v1/investigation-definitions/${(draft as Order).id}`)
        .set(ifMatch((draft as Order).version))
        .send({ definition: LAB_DEF }),
      200,
      'put',
    )) as Order;
    const published = (await ok(
      await pathologist
        .post(`/api/v1/investigation-definitions/${saved.id}/publish`)
        .set(ifMatch(saved.version)),
      200,
      'publish',
    )) as Order;
    expect(published.status).toBe('published');
    expect(
      (
        await pathologist
          .put(`/api/v1/investigation-definitions/${saved.id}`)
          .set(ifMatch(published.version))
          .send({ definition: LAB_DEF })
      ).status,
    ).toBe(409);
    // Version 2 retires version 1 when published.
    const v2 = (await create(
      pathologist,
      `/api/v1/services/${m.cbc!.id}/investigation-definitions`,
      {},
    )) as Order;
    await ok(
      await pathologist.post(`/api/v1/investigation-definitions/${v2.id}/publish`).set(ifMatch(v2.version)),
      200,
      'publish v2',
    );
    const versions = (await api().get(`/api/v1/services/${m.cbc!.id}/investigation-definitions`)).body.data;
    expect(versions.map((v: Order) => v.status)).toEqual(['published', 'retired']);

    const rad = (await create(
      radiologist,
      `/api/v1/services/${m.xray!.id}/investigation-definitions`,
      {},
    )) as Order;
    const radSaved = (await ok(
      await radiologist
        .put(`/api/v1/investigation-definitions/${rad.id}`)
        .set(ifMatch(rad.version))
        .send({
          definition: {
            kind: 'radiology',
            preparation: 'Remove metal objects.',
            durationMinutes: 20,
            sections: [
              { key: 'technique', label: 'Technique', defaultText: 'Single view.' },
              { key: 'findings', label: 'Findings' },
            ],
          },
        }),
      200,
      'rad put',
    )) as Order;
    await ok(
      await radiologist
        .post(`/api/v1/investigation-definitions/${rad.id}/publish`)
        .set(ifMatch(radSaved.version)),
      200,
      'rad publish',
    );
    const services = (await tech.get('/api/v1/investigation-services')).body.data;
    expect(services.find((s: { id: string }) => s.id === m.xray!.id).published).toMatchObject({ number: 1 });
    expect(services.find((s: { id: string }) => s.id === m.urine!.id).published).toBeNull();
  });
});

describe('AC-02 collection and accession', () => {
  it('collects one specimen per sample type, receives, rejects and recollects', async () => {
    const v = await visitWith([m.cbc!.id, m.urine!.id]);
    expect(v.orders[0]!.dueAt).not.toBeNull();
    expect((await collect(reception, [v.orders[0]!.id])).status).toBe(403);
    const col = (await ok(
      await collect(
        nurse,
        v.orders.map((o) => o.id),
      ),
      201,
      'collect',
    )) as {
      data: { id: string; number: string; sampleType: string; version: number; orders: unknown[] }[];
    };
    expect(col.data.map((s) => s.sampleType).sort()).toEqual(['Blood', 'Urine']);
    expect(col.data[0]!.number).toMatch(/\/SP\/\d{4}\/\d{6}$/);
    expect((await collect(nurse, [v.orders[0]!.id])).status).toBe(422);

    const labels = await nurse
      .get('/api/v1/specimens/labels')
      .query({ ids: col.data.map((s) => s.id).join(',') })
      .buffer(true);
    expect(labels.status).toBe(200);
    expect((labels.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    if (process.env.PDF_OUT) writeFileSync(`${process.env.PDF_OUT}/labels.pdf`, labels.body as Buffer);

    const blood = col.data.find((s) => s.sampleType === 'Blood')!;
    const urine = col.data.find((s) => s.sampleType === 'Urine')!;
    expect((await receive(nurse, blood)).status).toBe(403);
    const received = (await ok(await receive(tech, blood), 200, 'receive')) as { status: string };
    expect(received.status).toBe('received');
    const cbc = await order(v.orders[0]!.id);
    expect(cbc.status).toBe('received');
    const cancel = await reception
      .post(`/api/v1/orders/${cbc.id}/cancel`)
      .set(ifMatch(cbc.version))
      .send({ reason: 'Not needed' });
    expect(cancel.status).toBe(409);
    expect(cancel.body.code).toBe('order_in_process');

    expect(
      (
        await tech
          .post(`/api/v1/specimens/${urine.id}/reject`)
          .set(ifMatch(urine.version))
          .send({ reason: 'x' })
      ).status,
    ).toBe(422);
    const rejected = (await ok(
      await tech
        .post(`/api/v1/specimens/${urine.id}/reject`)
        .set(ifMatch(urine.version))
        .send({ reason: 'Haemolysed sample' }),
      200,
      'reject',
    )) as { status: string; rejectReason: string };
    expect(rejected).toMatchObject({ status: 'rejected', rejectReason: 'Haemolysed sample' });
    expect((await order(v.orders[1]!.id)).status).toBe('rejected');
    const again = (await ok(await collect(nurse, [v.orders[1]!.id]), 201, 'recollect')) as {
      data: { id: string }[];
    };
    expect(again.data[0]!.id).not.toBe(urine.id);
    const specimens = (await tech.get(`/api/v1/visits/${v.id}/specimens`)).body.data;
    expect(specimens.map((s: { status: string }) => s.status).sort()).toEqual([
      'collected',
      'received',
      'rejected',
    ]);
  });

  it('a cancelled visit cancels only orders that have not started', async () => {
    const v = await visitWith([m.cbc!.id, m.urine!.id]);
    await ok(await collect(nurse, [v.orders[0]!.id]), 201, 'collect');
    const visit = (await api().get(`/api/v1/visits/${v.id}`)).body;
    await ok(
      await reception
        .post(`/api/v1/visits/${v.id}/cancel`)
        .set(ifMatch(visit.version))
        .send({ reason: 'Patient left' }),
      200,
      'cancel visit',
    );
    const orders = (await api().get(`/api/v1/visits/${v.id}/orders`)).body.data as Order[];
    expect(orders.map((o) => o.status)).toEqual(['collected', 'cancelled']);
  });
});

/** Ordered → collected → received, ready for results. */
async function readyLab(serviceIds: string[], patientId?: string) {
  const v = await visitWith(serviceIds, patientId);
  const col = (await ok(
    await collect(
      nurse,
      v.orders.map((o) => o.id),
    ),
    201,
    'collect',
  )) as {
    data: { id: string; version: number }[];
  };
  for (const sp of col.data) await ok(await receive(tech, sp), 200, 'receive');
  return v;
}

const values = (p1: number, p2 = 12, p3 = 'Absent') => ({
  kind: 'lab',
  values: [
    { code: 'P1', value: p1 },
    { code: 'P2', value: p2 },
    { code: 'P3', value: p3 },
  ],
});

let critical: { visitId: string; patientId: string; orderId: string; resultId: string };

describe('AC-03 results, flags and verification', () => {
  it('enters, flags, submits and verifies; refuses self-verification when the setting is off', async () => {
    const v = await readyLab([m.cbc!.id, m.urine!.id]);
    const [cbc, urine] = v.orders as [Order, Order];
    const invalid = await tech
      .post(`/api/v1/lab/orders/${cbc.id}/results`)
      .send({ content: values(6.5, 12, 'Maybe') });
    expect(invalid.status).toBe(422);
    expect(
      (await nurse.post(`/api/v1/lab/orders/${cbc.id}/results`).send({ content: values(6.5) })).status,
    ).toBe(403);
    const draft = (await create(tech, `/api/v1/lab/orders/${cbc.id}/results`, {
      content: values(6.5),
    })) as Result;
    expect(draft).toMatchObject({ status: 'draft', versionNumber: 1, hasCritical: true, hasAbnormal: true });
    expect(draft.content.values!.map((x) => x.flag)).toEqual(['critical_low', 'high', null]);
    expect((await order(cbc.id)).status).toBe('in_progress');
    expect(
      (await tech.post(`/api/v1/lab/orders/${cbc.id}/results`).send({ content: values(6.5) })).body.code,
    ).toBe('result_exists');

    const wl = await tech.get('/api/v1/lab/worklist').query({ branchId: tenant.branchId });
    if (wl.status !== 200) throw new Error(JSON.stringify(wl.body));
    const worklist = wl.body.data;
    expect(worklist.find((o: { id: string }) => o.id === cbc.id).working).toMatchObject({ status: 'draft' });
    // Doctors do not see drafts.
    const form = (await doctor.agent.get(`/api/v1/orders/${cbc.id}/result-form`)).body;
    expect(form.versions).toEqual([]);
    expect(form.definitionNumber).toBe(2);

    const submitted = (await ok(
      await tech.post(`/api/v1/lab/results/${draft.id}/submit`).set(ifMatch(draft.version)),
      200,
      'submit',
    )) as Result;
    expect(submitted.status).toBe('entered');
    expect((await order(cbc.id)).status).toBe('resulted');
    expect(
      (await tech.post(`/api/v1/lab/results/${draft.id}/verify`).set(ifMatch(submitted.version))).status,
    ).toBe(403);
    const released = (await ok(
      await pathologist.post(`/api/v1/lab/results/${draft.id}/verify`).set(ifMatch(submitted.version)),
      200,
      'verify',
    )) as Result;
    expect(released).toMatchObject({ status: 'final', contentHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const reported = await order(cbc.id);
    expect(reported).toMatchObject({ status: 'reported', result: { versionNumber: 1, hasCritical: true } });
    critical = { visitId: v.id, patientId: v.patientId, orderId: cbc.id, resultId: draft.id };

    // Free-text fallback (no definition) and the self-verification setting (LB-03).
    const urineDraft = (await create(pathologist, `/api/v1/lab/orders/${urine.id}/results`, {
      content: { kind: 'lab', values: [{ code: 'RESULT', value: 'Normal' }] },
    })) as Result;
    expect(urineDraft.content).toMatchObject({
      sampleType: 'Urine',
      values: [{ unit: 'mg/dL', range: 'per laboratory' }],
    });
    const urineSubmitted = (await ok(
      await pathologist.post(`/api/v1/lab/results/${urineDraft.id}/submit`).set(ifMatch(urineDraft.version)),
      200,
      'submit urine',
    )) as Result;
    await setting('lab.allowSelfVerification', false);
    const self = await pathologist
      .post(`/api/v1/lab/results/${urineDraft.id}/verify`)
      .set(ifMatch(urineSubmitted.version));
    expect(self.status).toBe(409);
    expect(self.body.code).toBe('self_verification');
    await setting('lab.allowSelfVerification', true);
    await ok(
      await pathologist
        .post(`/api/v1/lab/results/${urineDraft.id}/verify`)
        .set(ifMatch(urineSubmitted.version)),
      200,
      'self verify',
    );
  });

  it('flags a change beyond the delta limit against the previous released value', async () => {
    // A second blood panel on the same visit (one walk-in per patient and doctor a day).
    const added = (
      (await create(reception, `/api/v1/visits/${critical.visitId}/orders`, {
        items: [{ serviceId: m.cbc!.id }],
      })) as { data: Order[] }
    ).data;
    const col = (await ok(await collect(nurse, [added[0]!.id]), 201, 'collect')) as {
      data: { id: string; version: number }[];
    };
    await ok(await receive(tech, col.data[0]!), 200, 'receive');
    const v = { orders: added };
    const r = (await create(tech, `/api/v1/lab/orders/${v.orders[0]!.id}/results`, {
      content: values(10, 8),
    })) as Result;
    const p1 = r.content.values!.find((x) => x.code === 'P1')!;
    expect(p1).toMatchObject({ flag: 'low', delta: { previous: 6.5, changePercent: 53.8 } });
    const form = (await tech.get(`/api/v1/orders/${v.orders[0]!.id}/result-form`)).body;
    expect(form.previous.P1).toMatchObject({ value: 6.5 });
  });
});

describe('AC-05 critical results', () => {
  it('emails the advising doctor without patient details and records the acknowledgement', async () => {
    await t.app.get(NotificationService).dispatchTenant(tenant.id);
    const mail = t.mail.outbox.filter((x) => x.to === doctor.email && x.subject.startsWith('Critical'));
    expect(mail).toHaveLength(1);
    const o = await order(critical.orderId);
    expect(mail[0]!.subject).toContain(o.number);
    const p = (await api().get(`/api/v1/patients/${critical.patientId}`)).body;
    expect(mail[0]!.text).not.toContain(p.name);
    expect(mail[0]!.text).not.toContain(p.uhid);

    const list = (await doctor.agent.get('/api/v1/results/critical')).body.data;
    expect(list.map((r: Result) => r.id)).toEqual([critical.resultId]);
    expect((await reception.post(`/api/v1/results/${critical.resultId}/acknowledge`).send({})).status).toBe(
      403,
    );
    const ack = (await ok(
      await doctor.agent
        .post(`/api/v1/results/${critical.resultId}/acknowledge`)
        .send({ note: 'Patient called' }),
      200,
      'ack',
    )) as { acknowledgement: { note: string } };
    expect(ack.acknowledgement.note).toBe('Patient called');
    expect(
      (await doctor.agent.post(`/api/v1/results/${critical.resultId}/acknowledge`).send({})).body.code,
    ).toBe('already_acknowledged');
    expect((await doctor.agent.get('/api/v1/results/critical')).body.data).toEqual([]);
  });
});

describe('AC-04 correction', () => {
  it('keeps the released version until the correction is verified', async () => {
    const id = critical.orderId;
    expect((await tech.post(`/api/v1/lab/orders/${id}/results`).send({ content: values(6.5) })).status).toBe(
      422,
    );
    const corr = (await create(tech, `/api/v1/lab/orders/${id}/results`, {
      content: values(6.9),
      reason: 'Transcription error',
    })) as Result;
    expect(corr).toMatchObject({
      versionNumber: 2,
      status: 'draft',
      correctionReason: 'Transcription error',
    });
    const mine = (rows: Result[]) => rows.filter((r) => r.orderId === id).map((r) => r.versionNumber);
    let current = (await doctor.agent.get(`/api/v1/visits/${critical.visitId}/results`)).body.data;
    expect(mine(current)).toEqual([1]);
    const saved = (await ok(
      await tech
        .patch(`/api/v1/lab/results/${corr.id}`)
        .set(ifMatch(corr.version))
        .send({ content: values(7.4) }),
      200,
      'patch',
    )) as Result;
    expect(saved.hasCritical).toBe(false);
    const sub = (await ok(
      await tech.post(`/api/v1/lab/results/${corr.id}/submit`).set(ifMatch(saved.version)),
      200,
      'submit',
    )) as Result;
    await ok(
      await pathologist.post(`/api/v1/lab/results/${corr.id}/verify`).set(ifMatch(sub.version)),
      200,
      'verify',
    );
    current = (await doctor.agent.get(`/api/v1/visits/${critical.visitId}/results`)).body.data;
    expect(mine(current)).toEqual([2]);
    const all = (await doctor.agent.get(`/api/v1/orders/${id}/results`)).body.data;
    expect(all.map((r: Result) => [r.versionNumber, r.status])).toEqual([
      [2, 'final'],
      [1, 'superseded'],
    ]);
    expect((await order(id)).result).toMatchObject({ versionNumber: 2, corrected: true });
    const old = await doctor.agent.get(`/api/v1/results/${critical.resultId}/pdf`).buffer(true);
    expect(old.status).toBe(200);
    if (process.env.PDF_OUT) writeFileSync(`${process.env.PDF_OUT}/lab-replaced.pdf`, old.body as Buffer);
  });
});

describe('AC-06 radiology', () => {
  it('schedules on a modality, refuses overlaps, writes and finalizes the report', async () => {
    const mod = (await create(radiologist, '/api/v1/modalities', {
      branchId: tenant.branchId,
      code: 'XR-1',
      name: 'X-ray room 1',
      modalityType: 'X-ray',
      slotMinutes: 15,
    })) as { id: string };
    expect(
      (
        await radiologist.post('/api/v1/modalities').send({
          branchId: tenant.branchId,
          code: 'XR-1',
          name: 'Again',
          modalityType: 'X-ray',
        })
      ).body.code,
    ).toBe('duplicate_code');
    const email = `xr-${word().toLowerCase()}@example.test`;
    const p = await patient({ email });
    const v = await visitWith([m.xray!.id, m.xray!.id], p.id);
    const [a, b] = v.orders as [Order, Order];
    const startAt = new Date(Date.now() + 86_400_000);
    startAt.setUTCHours(10, 0, 0, 0);
    const scheduled = (await ok(
      await reception
        .post(`/api/v1/radiology/orders/${a.id}/schedule`)
        .set(ifMatch(a.version))
        .send({ modalityId: mod.id, start: startAt.toISOString() }),
      200,
      'schedule',
    )) as Order & { scheduledEnd: string };
    expect(scheduled.status).toBe('scheduled');
    // The definition's duration (20 minutes) wins over the slot length.
    expect(new Date(scheduled.scheduledEnd).getTime() - startAt.getTime()).toBe(20 * 60_000);
    const clash = await reception
      .post(`/api/v1/radiology/orders/${b.id}/schedule`)
      .set(ifMatch(b.version))
      .send({ modalityId: mod.id, start: new Date(startAt.getTime() + 10 * 60_000).toISOString() });
    expect(clash.status).toBe(409);
    expect(clash.body.code).toBe('slot_taken');
    const day = (
      await radTech
        .get(`/api/v1/modalities/${mod.id}/schedule`)
        .query({ date: startAt.toISOString().slice(0, 10) })
    ).body.data;
    expect(day.map((x: { orderId: string }) => x.orderId)).toContain(a.id);
    await t.app.get(NotificationService).dispatchTenant(tenant.id);
    const sent = t.mail.outbox.filter((x) => x.to === email);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('Remove metal objects.');

    expect(
      (
        await radiologist.post(`/api/v1/radiology/orders/${a.id}/reports`).send({
          content: { kind: 'radiology', sections: [], impression: '' },
        })
      ).status,
    ).toBe(409);
    const started = (await ok(
      await radTech.post(`/api/v1/radiology/orders/${a.id}/start`).set(ifMatch(scheduled.version)),
      200,
      'start',
    )) as Order;
    expect(started.status).toBe('in_progress');
    const report = {
      kind: 'radiology',
      sections: [{ key: 'findings', text: 'No focal lesion seen.' }],
      impression: '',
    };
    expect(
      (await radTech.post(`/api/v1/radiology/orders/${a.id}/reports`).send({ content: report })).status,
    ).toBe(403);
    expect(
      (
        await radiologist
          .post(`/api/v1/radiology/orders/${a.id}/reports`)
          .send({ content: { ...report, sections: [{ key: 'nope', text: 'x' }] } })
      ).status,
    ).toBe(422);
    expect(
      (
        await radiologist
          .post(`/api/v1/radiology/orders/${a.id}/reports`)
          .send({ content: { ...report, imageLink: 'http://pacs.example.test/1' } })
      ).status,
    ).toBe(422);
    const draft = (await create(radiologist, `/api/v1/radiology/orders/${a.id}/reports`, {
      content: { ...report, imageLink: 'https://pacs.example.test/view/1' },
    })) as Result;
    expect((draft.content as unknown as { sections: { key: string }[] }).sections.map((s) => s.key)).toEqual([
      'technique',
      'findings',
    ]);
    expect(
      (await radiologist.post(`/api/v1/radiology/reports/${draft.id}/finalize`).set(ifMatch(draft.version)))
        .status,
    ).toBe(422);
    const saved = (await ok(
      await radiologist
        .patch(`/api/v1/radiology/reports/${draft.id}`)
        .set(ifMatch(draft.version))
        .send({
          content: { ...report, impression: 'Normal study.', imageLink: 'https://pacs.example.test/view/1' },
        }),
      200,
      'save report',
    )) as Result;
    const final = (await ok(
      await radiologist.post(`/api/v1/radiology/reports/${draft.id}/finalize`).set(ifMatch(saved.version)),
      200,
      'finalize',
    )) as Result;
    expect(final.status).toBe('final');
    expect((await order(a.id)).status).toBe('reported');
    const pdf = await reception.get(`/api/v1/results/${draft.id}/pdf`).buffer(true);
    expect(pdf.status).toBe(200);
    if (process.env.PDF_OUT) writeFileSync(`${process.env.PDF_OUT}/radiology.pdf`, pdf.body as Buffer);
  });
});

describe('AC-07 outsourced tests, attachments and the module entitlement', () => {
  it('sends out, attaches the external report and keeps attaching without the laboratory module', async () => {
    const v = await readyLab([m.vitd!.id]);
    const o = await order(v.orders[0]!.id);
    const sent = (await ok(
      await tech
        .post(`/api/v1/lab/orders/${o.id}/send-out`)
        .set(ifMatch(o.version))
        .send({ externalLab: 'Reference Lab Ltd' }),
      200,
      'send out',
    )) as Order;
    expect(sent.externalLab).toBe('Reference Lab Ltd');
    const att = await tech
      .post(`/api/v1/orders/${o.id}/attachments`)
      .field('title', 'External report')
      .attach('file', PDF, 'external.pdf');
    expect(att.status).toBe(201);
    expect(att.body).toMatchObject({ category: 'lab_report', contentType: 'application/pdf' });
    expect((await doctor.agent.get(`/api/v1/orders/${o.id}/attachments`)).body.data).toHaveLength(1);

    const off = await visitWith([m.cbc!.id]);
    await withAdmin((c) =>
      c.query(
        `INSERT INTO platform.entitlement_overrides (id, tenant_id, key, value, reason, approved_by)
         VALUES (gen_random_uuid(), $1, 'feature.module.laboratory', '{"enabled": false}', 'test', gen_random_uuid())`,
        [tenant.id],
      ),
    );
    try {
      const refused = await collect(nurse, [off.orders[0]!.id]);
      expect(refused.status).toBe(403);
      expect(refused.body.type ?? refused.body.code).toMatch(/entitlement/);
      const attach = await reception
        .post(`/api/v1/orders/${off.orders[0]!.id}/attachments`)
        .field('title', 'Report from outside lab')
        .attach('file', PDF, 'outside.pdf');
      expect(attach.status).toBe(201);
    } finally {
      await withAdmin((c) =>
        c.query(
          `UPDATE platform.entitlement_overrides SET revoked_at = now()
            WHERE tenant_id = $1 AND key = 'feature.module.laboratory'`,
          [tenant.id],
        ),
      );
    }
  });
});

describe('AC-08 reports and sharing', () => {
  it('prints released results only, prints the visit report and emails the patient', async () => {
    const email = `lab-${word().toLowerCase()}@example.test`;
    const p = await patient({ email });
    const v = await readyLab([m.cbc!.id, m.urine!.id], p.id);
    const r = (await create(tech, `/api/v1/lab/orders/${v.orders[0]!.id}/results`, {
      content: values(13.2, 7),
    })) as Result;
    expect((await doctor.agent.get(`/api/v1/results/${r.id}/pdf`)).status).toBe(409);
    expect((await doctor.agent.get(`/api/v1/visits/${v.id}/results`)).body.data).toEqual([]);
    const s = (await ok(
      await tech.post(`/api/v1/lab/results/${r.id}/submit`).set(ifMatch(r.version)),
      200,
      'submit',
    )) as Result;
    await ok(
      await pathologist.post(`/api/v1/lab/results/${r.id}/verify`).set(ifMatch(s.version)),
      200,
      'verify',
    );

    const pdf = await doctor.agent.get(`/api/v1/results/${r.id}/pdf`).buffer(true);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['cache-control']).toBe('no-store');
    if (process.env.PDF_OUT) writeFileSync(`${process.env.PDF_OUT}/lab-report.pdf`, pdf.body as Buffer);
    const visitPdf = await reception.get(`/api/v1/visits/${v.id}/lab-report`).buffer(true);
    expect(visitPdf.status).toBe(200);
    expect((await billing.get(`/api/v1/visits/${v.id}/results`)).status).toBe(403);
    expect((await billing.get(`/api/v1/results/${r.id}/pdf`)).status).toBe(403);

    const share = await reception.post(`/api/v1/results/${r.id}/share`).send({ channel: 'email' });
    expect(share.status).toBe(202);
    await t.app.get(NotificationService).dispatchTenant(tenant.id);
    const sent = t.mail.outbox.filter((x) => x.to === email);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.attachments![0]!.content.subarray(0, 5).toString()).toBe('%PDF-');
    const patientResults = (await doctor.agent.get(`/api/v1/patients/${p.id}/results`)).body.data;
    expect(patientResults.map((x: Result) => x.id)).toEqual([r.id]);
  });
});

describe('AC-09 access, isolation, read-only, merge and timeline', () => {
  it('keeps tenants apart, finishes work in read-only states and records the timeline', async () => {
    const v = await readyLab([m.cbc!.id]);
    const other = await registerTenant(t, tenantInput());
    const o = t.tenant(other.id);
    expect((await o.get(`/api/v1/orders/${v.orders[0]!.id}/result-form`)).status).toBe(404);
    expect((await o.post('/api/v1/lab/collect').send({ orderIds: [v.orders[0]!.id] })).status).toBe(404);
    expect((await o.get(`/api/v1/visits/${v.id}/specimens`)).status).toBe(404);

    const pending = await visitWith([m.cbc!.id]);
    const redis = t.app.get<Redis>(REDIS);
    await redis.set(`subscription-status:${tenant.id}`, 'expired', 'EX', 60);
    try {
      expect((await collect(nurse, [pending.orders[0]!.id])).status).toBe(403);
      const r = (await create(tech, `/api/v1/lab/orders/${v.orders[0]!.id}/results`, {
        content: values(14),
      })) as Result;
      const s = (await ok(
        await tech.post(`/api/v1/lab/results/${r.id}/submit`).set(ifMatch(r.version)),
        200,
        'submit',
      )) as Result;
      expect(
        (await pathologist.post(`/api/v1/lab/results/${r.id}/verify`).set(ifMatch(s.version))).status,
      ).toBe(200);
    } finally {
      await redis.del(`subscription-status:${tenant.id}`);
    }

    expect(t.app.get(PatientLinkRegistry).list()).toEqual(
      expect.arrayContaining([
        'lab_specimens',
        'investigation_results',
        'result_acknowledgements',
        'order_attachments',
      ]),
    );
    const timeline = await api().get(`/api/v1/patients/${v.patientId}/timeline`);
    expect(timeline.body.data.map((e: { action: string }) => e.action)).toEqual(
      expect.arrayContaining(['specimen.collected', 'specimen.received', 'result.released']),
    );
  });
});
