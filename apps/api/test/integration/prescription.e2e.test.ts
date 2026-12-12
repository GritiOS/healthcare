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
 * Phase 11 acceptance (docs/phases/PHASE_11_DIAGNOSIS_PRESCRIPTION.md, AC-01…AC-07). The branch time zone is
 * chosen so that local time is about 06:00 when the run starts (as in the Phase 08–10 tests).
 */

let t: TestApp;
let tenant: RegisteredTenant;
const api = () => t.tenant(tenant.id);

const offsetHours = (() => {
  let o = 6 - new Date().getUTCHours();
  if (o < -12) o += 24;
  return o;
})();
const TZ = offsetHours === 0 ? 'Etc/GMT' : `Etc/GMT${offsetHours > 0 ? '-' : '+'}${Math.abs(offsetHours)}`;
const localDay = (days = 0) =>
  new Date(Date.now() + offsetHours * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
const word = () =>
  Array.from({ length: 7 }, (_, i) =>
    String.fromCharCode((i ? 97 : 65) + Math.floor(Math.random() * 26)),
  ).join('');

interface Doctor {
  membershipId: string;
  agent: Agent;
}
let doctor: Doctor;
let doctor2: Doctor;
let unregistered: Doctor;
let reception: Agent;
let billing: Agent;
let pharmacist: Agent;
let nurse: Agent;
const m: Record<string, { id: string }> = {};
let codeVersionId: string;

type Doc = {
  id: string;
  documentId: string;
  versionNo: number;
  status: string;
  version: number;
  documentNumber: string | null;
  alerts: { kind: string; item: number | null; blocking: boolean }[];
  content: Record<string, unknown>;
  [k: string]: unknown;
};

async function create(as: Agent, path: string, body: Record<string, unknown>, status = 201) {
  const res = await as.post(path).send(body);
  if (res.status !== status) throw new Error(`${path} ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

async function setting(key: string, value: unknown) {
  const current = await api()
    .get('/api/v1/settings')
    .query({ scopeType: 'branch', scopeId: tenant.branchId });
  const existing = current.body.data?.find(
    (s: { key: string; source: string }) => s.key === key && s.source === 'branch',
  );
  const req = api().put(`/api/v1/settings/${key}`);
  if (existing) req.set(ifMatch(existing.overrideVersion));
  const res = await req.send({ scopeType: 'branch', scopeId: tenant.branchId, value });
  if (res.status !== 200) throw new Error(`setting ${key} ${res.status} ${JSON.stringify(res.body)}`);
}

async function setupDoctor(registered = true): Promise<Doctor> {
  const d = await addUser(
    t,
    tenant.id,
    [{ roleKey: 'doctor', scopeType: 'branch', scopeId: tenant.branchId }],
    { isPrescriber: true },
  );
  const profile = await api()
    .put(`/api/v1/doctors/${d.membershipId}/profile`)
    .send(
      registered
        ? {
            registrationCouncil: 'State Medical Council',
            registrationNumber: `R${word()}`,
            qualifications: 'MBBS, MD',
          }
        : { qualifications: 'MBBS' },
    );
  if (profile.status !== 200) throw new Error(`profile ${profile.status} ${JSON.stringify(profile.body)}`);
  const rows = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
    branchId: tenant.branchId,
    weekday,
    startsAt: '00:00',
    endsAt: '23:45',
    slotMinutes: 15,
    validFrom: localDay(-1),
  }));
  const av = await api().put(`/api/v1/doctors/${d.membershipId}/availability`).send({ rows });
  if (av.status !== 200) throw new Error(`availability ${av.status} ${JSON.stringify(av.body)}`);
  return { membershipId: d.membershipId, agent: d.agent };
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

async function visit(id: string) {
  return (await api().get(`/api/v1/visits/${id}`)).body as { id: string; version: number; status: string };
}

/** A walk-in visit started by its doctor. */
async function newVisit(who: Doctor = doctor, patientId?: string) {
  const p = patientId ?? (await patient()).id;
  const res = await reception
    .post('/api/v1/queue/walk-in')
    .send({ branchId: tenant.branchId, doctorId: who.membershipId, patientId: p });
  if (res.status !== 201) throw new Error(`walk-in ${res.status} ${JSON.stringify(res.body)}`);
  const id = res.body.encounterId as string;
  const s = await who.agent.post(`/api/v1/visits/${id}/start`).set(ifMatch((await visit(id)).version));
  if (s.status !== 200) throw new Error(`start ${s.status} ${JSON.stringify(s.body)}`);
  return { id, patientId: p };
}

const start = (as: Agent, visitId: string, kind: string, content: Record<string, unknown>) =>
  as.post(`/api/v1/visits/${visitId}/documents`).send({ kind, content });
const sign = (as: Agent, d: Doc, body: Record<string, unknown> = {}) =>
  as.post(`/api/v1/clinical-documents/${d.id}/sign`).set(ifMatch(d.version)).send(body);
const edit = (as: Agent, d: Doc, content: Record<string, unknown>) =>
  as.patch(`/api/v1/clinical-documents/${d.id}`).set(ifMatch(d.version)).send({ content });
const master = async (resource: string, body: Record<string, unknown>) =>
  (await create(api(), `/api/v1/masters/${resource}`, body)) as { id: string };

const paracetamol = { genericName: 'Paracetamol', strength: '500 mg', form: 'tablet', dose: '1 tablet' };

beforeAll(async () => {
  t = await createTestApp();
  tenant = await registerTenant(t, tenantInput());
  const hours = await api()
    .put(`/api/v1/branches/${tenant.branchId}/hours`)
    .send({
      sessions: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt: '00:00', closesAt: '23:59' })),
    });
  if (hours.status !== 200) throw new Error(`hours ${hours.status}`);
  await setting('general.timeZone', TZ);
  doctor = await setupDoctor();
  doctor2 = await setupDoctor();
  unregistered = await setupDoctor(false);
  const role = async (roleKey: string) =>
    (await addUser(t, tenant.id, [{ roleKey, scopeType: 'branch', scopeId: tenant.branchId }])).agent;
  reception = await role('receptionist');
  billing = await role('billing_executive');
  pharmacist = await role('pharmacist');
  nurse = await role('nurse');

  const tax = await master('tax-codes', { code: `G${word()}`, name: 'Exempt', rateBp: 0, sacHsn: '999311' });
  const cat = await master('service-categories', { code: `C${word()}`, name: 'Investigations' });
  const service = (code: string, name: string, kind: string) =>
    master('services', { code: `${code}${word()}`, name, kind, categoryId: cat.id, taxCodeId: tax.id });
  m.cbc = await service('CBC', 'Complete blood count', 'lab');
  m.xray = await service('XR', 'X-ray chest', 'radiology');
  m.consult = await service('CON', 'Consultation', 'consultation');
  await create(api(), '/api/v1/tariffs', {
    serviceId: m.cbc.id,
    scopeType: 'organization',
    amountMinor: 35000,
  });
  m.amox = await master('medicines', {
    genericName: 'Amoxicillin',
    dosageForm: 'capsule',
    strength: '500 mg',
    route: 'oral',
  });
  m.morphine = await master('medicines', {
    genericName: `Controlled ${word()}`,
    dosageForm: 'tablet',
    strength: '10 mg',
    route: 'oral',
    schedule: 'narcotic',
  });
  m.term = await master('diagnosis-terms', { display: `Viral fever ${word()}` });

  // A published code-system version (no codes are shipped; this one is test data).
  await withAdmin((c) =>
    c.query(`DELETE FROM platform.codes WHERE version_id IN (SELECT id FROM platform.code_system_versions WHERE status = 'draft');
             DELETE FROM platform.code_system_versions WHERE status = 'draft'`),
  );
  const v = await t
    .platform()
    .post('/api/v1/platform/code-systems/icd10/versions')
    .send({ label: `rx-${word()}`, sourceNote: 'Integration test codes' });
  const imported = await t
    .platform()
    .post(`/api/v1/platform/code-systems/versions/${v.body.id}/codes`)
    .send({ codes: [{ code: 'T10.1', display: 'Test condition ten' }] });
  await t
    .platform()
    .post(`/api/v1/platform/code-systems/versions/${v.body.id}/publish`)
    .set(ifMatch(imported.body.version));
  codeVersionId = v.body.id;
});
afterAll(async () => t.close());

describe('AC-01 diagnosis', () => {
  it('stores codes with their version, terms and free text; one primary; coding-required setting; amend', async () => {
    const v = await newVisit();
    const bad = await start(doctor.agent, v.id, 'diagnosis', {
      entries: [
        { code: { versionId: codeVersionId, code: 'NOPE' }, type: 'primary', certainty: 'confirmed' },
      ],
    });
    expect(bad.status).toBe(422);
    const res = await start(doctor.agent, v.id, 'diagnosis', {
      entries: [
        { code: { versionId: codeVersionId, code: 'T10.1' }, type: 'secondary', certainty: 'confirmed' },
        { termId: m.term!.id, type: 'secondary', certainty: 'provisional' },
        { text: 'Dehydration', type: 'secondary', certainty: 'differential', note: 'Mild' },
      ],
    });
    expect(res.status).toBe(201);
    let d = res.body as Doc;
    expect(d).toMatchObject({ kind: 'diagnosis', title: 'Diagnosis', status: 'draft' });
    const entries = d.content.entries as Record<string, unknown>[];
    expect(entries[0]).toMatchObject({
      code: { system: 'icd10', versionId: codeVersionId, code: 'T10.1', display: 'Test condition ten' },
      display: 'Test condition ten',
    });
    expect(entries[1]).toMatchObject({ termId: m.term!.id, code: null });
    expect(entries[2]).toMatchObject({ display: 'Dehydration', note: 'Mild', code: null, termId: null });
    expect((await start(doctor.agent, v.id, 'diagnosis', { entries: [] })).body.code).toBe(
      'diagnosis_exists',
    );

    const noPrimary = await sign(doctor.agent, d);
    expect(noPrimary.status).toBe(422);
    expect(noPrimary.body.errors[0].code).toBe('primary');
    // The stored form is accepted when the doctor edits the draft.
    const edited = await edit(doctor.agent, d, {
      entries: entries.map((e, i) => (i === 0 ? { ...e, type: 'primary' } : e)),
    });
    expect(edited.status).toBe(200);
    d = edited.body;

    await setting('diagnosis.codingRequired', true);
    try {
      const coding = await sign(doctor.agent, d);
      expect(coding.status).toBe(422);
      expect(coding.body.errors).toEqual([
        expect.objectContaining({ field: 'content.entries.2.text', code: 'coding_required' }),
      ]);
    } finally {
      await setting('diagnosis.codingRequired', false);
    }
    const signed = await sign(doctor.agent, d);
    expect(signed.status).toBe(200);
    expect(signed.body.documentNumber).toBeNull();

    const amended = await doctor.agent
      .post(`/api/v1/clinical-documents/${d.id}/amend`)
      .set(ifMatch(signed.body.version))
      .send({
        reason: 'Diagnosis confirmed',
        content: { entries: [{ text: 'Dengue fever', type: 'primary', certainty: 'confirmed' }] },
      });
    expect(amended.status).toBe(201);
    expect(amended.body).toMatchObject({ versionNo: 2, status: 'final' });
  });
});

describe('AC-02 prescription', () => {
  it('checks lines, refuses controlled medicines, needs a reason for allergy matches and numbers at signing', async () => {
    const p = await patient();
    const allergy = await api()
      .post(`/api/v1/patients/${p.id}/summary/allergies`)
      .send({ category: 'medication', substance: 'Amoxicillin', reaction: 'Rash', severity: 'moderate' });
    expect(allergy.status).toBe(201);
    const v = await newVisit(doctor, p.id);
    expect((await start(doctor.agent, v.id, 'prescription', { items: [{ dose: '1' }] })).status).toBe(422);
    const res = await start(doctor.agent, v.id, 'prescription', {
      items: [
        { ...paracetamol, frequency: '1-0-1', timing: 'after_food', duration: { value: 5, unit: 'days' } },
        { medicineId: m.amox!.id, genericName: 'Amoxicillin', strength: '500 mg', frequency: '1-1-1' },
        { genericName: 'paracetamol', strength: '650 mg', duration: 'continue' },
      ],
      advice: 'Plenty of fluids.',
      reviewDate: localDay(7),
    });
    expect(res.status).toBe(201);
    let d = res.body as Doc;
    expect(d.alerts.map((a) => [a.kind, a.item, a.blocking])).toEqual([
      ['allergy', 1, true],
      ['duplicate', 2, false],
    ]);
    expect((await start(doctor.agent, v.id, 'prescription', { items: [] })).body.code).toBe(
      'prescription_exists',
    );

    // Controlled medicines are refused until the legal rules are validated (P11-1).
    const controlled = await edit(doctor.agent, d, {
      ...d.content,
      items: [...(d.content.items as unknown[]), { medicineId: m.morphine!.id, genericName: 'Controlled' }],
    });
    expect(controlled.body.alerts.map((a: { kind: string }) => a.kind)).toContain('controlled');
    d = controlled.body;
    const refused = await sign(doctor.agent, d);
    expect(refused.status).toBe(422);
    expect(refused.body.errors[0]).toMatchObject({ field: 'content.items.3.medicineId', code: 'controlled' });
    d = (await edit(doctor.agent, d, { ...d.content, items: (d.content.items as unknown[]).slice(0, 3) }))
      .body;

    const alert = await sign(doctor.agent, d);
    expect(alert.status).toBe(409);
    expect(alert.body.code).toBe('allergy_alert');
    const signed = await sign(doctor.agent, d, { allergyReason: 'Tolerated amoxicillin last year' });
    expect(signed.status).toBe(200);
    expect(signed.body.documentNumber).toMatch(/\/RX\//);
    expect(signed.body.content.allergyOverride).toEqual({
      reason: 'Tolerated amoxicillin last year',
      substances: ['Amoxicillin'],
    });
    expect(signed.body.alerts).toEqual([]);

    // Amendment keeps the number; the earlier override carries over with the content.
    const amended = await doctor.agent
      .post(`/api/v1/clinical-documents/${d.id}/amend`)
      .set(ifMatch(signed.body.version))
      .send({ reason: 'Dose changed', content: { ...signed.body.content, advice: 'Rest for three days.' } });
    expect(amended.status).toBe(201);
    expect(amended.body).toMatchObject({ versionNo: 2, documentNumber: signed.body.documentNumber });
    expect(amended.body.content.allergyOverride.reason).toBe('Tolerated amoxicillin last year');
  });

  it('needs a prescriber with a registration number to sign', async () => {
    const v = await newVisit(unregistered);
    const d = (await start(unregistered.agent, v.id, 'prescription', { items: [paracetamol] })).body as Doc;
    expect(d.alerts.map((a) => a.kind)).toEqual(['allergy_status_unknown']);
    const res = await sign(unregistered.agent, d);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('registration_missing');
    const empty = (await start(unregistered.agent, (await newVisit(unregistered)).id, 'prescription', {}))
      .body;
    expect((await sign(unregistered.agent, empty)).status).toBe(422);
  });
});

describe('AC-03 orders', () => {
  it('numbers and charges orders, leaves unpriced services unpriced and cancels only unbilled orders', async () => {
    const v = await newVisit();
    const notOrderable = await doctor.agent
      .post(`/api/v1/visits/${v.id}/orders`)
      .send({ items: [{ serviceId: m.consult!.id }] });
    expect(notOrderable.status).toBe(422);
    expect(notOrderable.body.errors[0].code).toBe('not_orderable');
    const res = await doctor.agent.post(`/api/v1/visits/${v.id}/orders`).send({
      items: [
        { serviceId: m.cbc!.id, priority: 'urgent', clinicalNote: 'Fever for 3 days' },
        { serviceId: m.xray!.id },
      ],
    });
    expect(res.status).toBe(201);
    const [cbc, xray] = res.body.data;
    expect(cbc).toMatchObject({
      service: { kind: 'lab', name: 'Complete blood count' },
      priority: 'urgent',
      charge: { amountMinor: 35000, status: 'unbilled' },
      advisedBy: { id: doctor.membershipId },
      status: 'ordered',
    });
    expect(cbc.number).toMatch(/\/LAB\//);
    expect(xray.number).toMatch(/\/OR\//);
    expect(xray.charge).toBeNull();
    const charges = (await billing.get(`/api/v1/visits/${v.id}/billing`)).body.charges as {
      origin: string;
    }[];
    expect(charges.filter((c) => c.origin === 'order')).toHaveLength(1);

    // Desk orders are recorded as advised by the visit's doctor (R11-8); billing sees but does not order.
    const desk = await reception
      .post(`/api/v1/visits/${v.id}/orders`)
      .send({ items: [{ serviceId: m.cbc!.id }] });
    expect(desk.status).toBe(201);
    expect(desk.body.data[0]).toMatchObject({ advisedBy: { id: doctor.membershipId } });
    expect(
      (await billing.post(`/api/v1/visits/${v.id}/orders`).send({ items: [{ serviceId: m.cbc!.id }] }))
        .status,
    ).toBe(403);
    expect((await billing.get(`/api/v1/visits/${v.id}/orders`)).body.data).toHaveLength(3);

    const noReason = await doctor.agent
      .post(`/api/v1/orders/${desk.body.data[0].id}/cancel`)
      .set(ifMatch(1))
      .send({});
    expect(noReason.status).toBe(422);
    const cancelled = await doctor.agent
      .post(`/api/v1/orders/${desk.body.data[0].id}/cancel`)
      .set(ifMatch(1))
      .send({ reason: 'Duplicate order' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toMatchObject({ status: 'cancelled', charge: { status: 'cancelled' } });

    expect((await billing.post(`/api/v1/visits/${v.id}/bills`)).status).toBe(201);
    const billed = await doctor.agent
      .post(`/api/v1/orders/${cbc.id}/cancel`)
      .set(ifMatch(1))
      .send({ reason: 'Not needed' });
    expect(billed.status).toBe(409);
    expect(billed.body.code).toBe('order_billed');

    const list = await doctor.agent.get(`/api/v1/patients/${v.patientId}/orders`);
    expect(list.body.data).toHaveLength(3);
  });

  it('cancels a cancelled visit’s orders', async () => {
    const p = await patient();
    const res = await reception
      .post('/api/v1/queue/walk-in')
      .send({ branchId: tenant.branchId, doctorId: doctor.membershipId, patientId: p.id });
    const id = res.body.encounterId as string;
    await reception.post(`/api/v1/visits/${id}/orders`).send({ items: [{ serviceId: m.cbc!.id }] });
    const cancel = await reception
      .post(`/api/v1/visits/${id}/cancel`)
      .set(ifMatch((await visit(id)).version))
      .send({ reason: 'Patient left' });
    expect(cancel.status).toBe(200);
    const orders = (await doctor.agent.get(`/api/v1/visits/${id}/orders`)).body.data;
    expect(orders[0]).toMatchObject({ status: 'cancelled', charge: { status: 'cancelled' } });
  });
});

describe('AC-04 doctor sets', () => {
  it('keeps sets personal and checks their items', async () => {
    const set = await doctor.agent.post('/api/v1/doctor-sets').send({
      kind: 'prescription',
      name: 'Fever',
      items: [{ ...paracetamol, frequency: '1-0-1' }],
    });
    expect(set.status).toBe(201);
    expect(
      (
        await doctor.agent
          .post('/api/v1/doctor-sets')
          .send({ kind: 'prescription', name: 'fever', items: [paracetamol] })
      ).body.code,
    ).toBe('duplicate_name');
    const orders = await doctor.agent
      .post('/api/v1/doctor-sets')
      .send({ kind: 'orders', name: 'Fever work-up', items: [{ serviceId: m.cbc!.id }] });
    expect(orders.status).toBe(201);
    expect(orders.body.items).toEqual([{ serviceId: m.cbc!.id, priority: 'routine' }]);
    expect(
      (
        await doctor.agent
          .post('/api/v1/doctor-sets')
          .send({ kind: 'orders', name: 'Bad', items: [{ serviceId: m.consult!.id }] })
      ).status,
    ).toBe(422);

    const mine = await doctor.agent.get('/api/v1/doctor-sets').query({ kind: 'prescription' });
    expect(mine.body.data.map((s: { name: string }) => s.name)).toEqual(['Fever']);
    expect((await doctor2.agent.get('/api/v1/doctor-sets')).body.data).toEqual([]);
    expect(
      (await doctor2.agent.patch(`/api/v1/doctor-sets/${set.body.id}`).set(ifMatch(1)).send({ name: 'Mine' }))
        .status,
    ).toBe(404);
    const changed = await doctor.agent
      .patch(`/api/v1/doctor-sets/${set.body.id}`)
      .set(ifMatch(1))
      .send({ items: [{ genericName: 'Cetirizine' }], isActive: false });
    expect(changed.body).toMatchObject({
      isActive: false,
      items: [{ genericName: 'Cetirizine' }],
      version: 2,
    });
    expect((await reception.get('/api/v1/doctor-sets')).status).toBe(403);
  });
});

describe('AC-05 / AC-06 PDF and email', () => {
  it('prints signed prescriptions, bills and receipts, and emails the prescription', async () => {
    const email = `rx-${word().toLowerCase()}@example.test`;
    const p = await patient({ email });
    const v = await newVisit(doctor, p.id);
    await nurse
      .post(`/api/v1/visits/${v.id}/vitals`)
      .send({ values: { pulsePerMin: 84, temperatureC: 38.2 } });
    await doctor.agent.post(`/api/v1/visits/${v.id}/orders`).send({ items: [{ serviceId: m.cbc!.id }] });
    const dx = (
      await start(doctor.agent, v.id, 'diagnosis', {
        entries: [{ text: 'Viral fever', type: 'primary', certainty: 'provisional' }],
      })
    ).body;
    await sign(doctor.agent, dx);
    const d = (await start(doctor.agent, v.id, 'prescription', { items: [paracetamol], advice: 'Rest' }))
      .body as Doc;
    expect((await doctor.agent.get(`/api/v1/clinical-documents/${d.id}/pdf`)).status).toBe(409);
    const signed = (await sign(doctor.agent, d)).body as Doc;

    const pdf = await pharmacist.get(`/api/v1/clinical-documents/${d.id}/pdf`).buffer(true);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['cache-control']).toBe('no-store');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    // Set PDF_OUT to a folder to look at the rendered documents.
    if (process.env.PDF_OUT) writeFileSync(`${process.env.PDF_OUT}/prescription.pdf`, pdf.body as Buffer);
    expect((await reception.get(`/api/v1/clinical-documents/${d.id}/pdf`)).status).toBe(403);
    expect((await doctor.agent.get(`/api/v1/clinical-documents/${dx.id}/pdf`)).status).toBe(404);

    // A superseded version still prints (with the "replaced" banner); A5 paper.
    await setting('print.paperSize', 'A5');
    const v2 = await doctor.agent
      .post(`/api/v1/clinical-documents/${d.id}/amend`)
      .set(ifMatch(signed.version))
      .send({ reason: 'Advice added', content: { ...signed.content, advice: 'Rest and fluids' } });
    expect(v2.status).toBe(201);
    expect((await doctor.agent.get(`/api/v1/clinical-documents/${d.id}/pdf`)).status).toBe(200);
    await setting('print.paperSize', 'A4');

    // Email: queued, then sent by the worker with the PDF attached.
    expect(
      (await reception.post(`/api/v1/clinical-documents/${v2.body.id}/share`).send({ channel: 'email' }))
        .status,
    ).toBe(403);
    expect(
      (await pharmacist.post(`/api/v1/clinical-documents/${d.id}/share`).send({ channel: 'email' })).status,
    ).toBe(409);
    const share = await pharmacist
      .post(`/api/v1/clinical-documents/${v2.body.id}/share`)
      .send({ channel: 'email' });
    expect(share.status).toBe(202);
    expect(share.body).toEqual({
      queued: true,
      recipient: expect.stringMatching(/^rx\*\*\*@example\.test$/),
    });
    await t.app.get(NotificationService).dispatchTenant(tenant.id);
    const sent = t.mail.outbox.filter((x) => x.to === email);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.attachments![0]).toMatchObject({ contentType: 'application/pdf' });
    expect(sent[0]!.attachments![0]!.content.subarray(0, 5).toString()).toBe('%PDF-');
    expect(sent[0]!.text).toContain(signed.documentNumber!);

    const optedOut = await patient({ email: `no-${email}` });
    const optOut = await api()
      .patch(`/api/v1/patients/${optedOut.id}`)
      .set(ifMatch(optedOut.version))
      .send({ communicationOptOuts: ['email'] });
    expect(optOut.status).toBe(200);
    const noEmail = await patient();
    for (const [pid, code] of [
      [optedOut.id, 'opted_out'],
      [noEmail.id, 'no_email'],
    ] as const) {
      const ov = await newVisit(doctor, pid);
      const od = (await start(doctor.agent, ov.id, 'prescription', { items: [paracetamol] })).body;
      const os = (await sign(doctor.agent, od)).body;
      const r = await doctor.agent
        .post(`/api/v1/clinical-documents/${os.id}/share`)
        .send({ channel: 'email' });
      expect(r.status).toBe(409);
      expect(r.body.code).toBe(code);
    }

    // Bill and receipt PDFs (R11-13).
    const bill = (await billing.post(`/api/v1/visits/${v.id}/bills`)).body;
    const paid = await billing
      .post(`/api/v1/bills/${bill.id}/payments`)
      .send({ amountMinor: 35000, mode: 'cash' });
    expect(paid.status).toBe(201);
    const billPdf = await billing.get(`/api/v1/bills/${bill.id}/pdf`).buffer(true);
    expect(billPdf.status).toBe(200);
    expect((billPdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    if (process.env.PDF_OUT) writeFileSync(`${process.env.PDF_OUT}/bill.pdf`, billPdf.body as Buffer);
    const receipt = await billing.get(`/api/v1/payments/${paid.body.payments[0].id}/receipt`).buffer(true);
    expect(receipt.status).toBe(200);
    expect(receipt.headers['content-type']).toBe('application/pdf');
  });
});

describe('AC-07 access, isolation, read-only, merge and timeline', () => {
  it('lets pharmacists read prescriptions only, keeps tenants apart and stops orders in read-only states', async () => {
    const v = await newVisit();
    const d = (await start(doctor.agent, v.id, 'prescription', { items: [paracetamol] })).body as Doc;
    expect((await pharmacist.get(`/api/v1/visits/${v.id}/prescription`)).body.data).toEqual([]);
    await sign(doctor.agent, d);
    const rx = await pharmacist.get(`/api/v1/visits/${v.id}/prescription`);
    expect(rx.body.data).toHaveLength(1);
    expect((await pharmacist.get(`/api/v1/visits/${v.id}/documents`)).status).toBe(403);
    expect((await reception.get(`/api/v1/visits/${v.id}/prescription`)).status).toBe(403);
    const forPatient = await pharmacist.get(`/api/v1/patients/${v.patientId}/prescriptions`);
    expect(forPatient.body.data.map((x: Doc) => x.kind)).toEqual(['prescription']);

    const order = (
      await doctor.agent.post(`/api/v1/visits/${v.id}/orders`).send({ items: [{ serviceId: m.cbc!.id }] })
    ).body.data[0];
    const set = (
      await doctor.agent
        .post('/api/v1/doctor-sets')
        .send({ kind: 'orders', name: `Iso ${word()}`, items: [{ serviceId: m.cbc!.id }] })
    ).body;
    const other = await registerTenant(t, tenantInput());
    const o = t.tenant(other.id);
    expect((await o.get(`/api/v1/visits/${v.id}/orders`)).status).toBe(404);
    expect((await o.get(`/api/v1/clinical-documents/${d.id}/pdf`)).status).toBe(404);
    expect(
      (await o.post(`/api/v1/orders/${order.id}/cancel`).set(ifMatch(1)).send({ reason: 'x x x' })).status,
    ).toBe(404);
    expect((await o.patch(`/api/v1/doctor-sets/${set.id}`).set(ifMatch(1)).send({ name: 'x' })).status).toBe(
      404,
    );

    const redis = t.app.get<Redis>(REDIS);
    await redis.set(`subscription-status:${tenant.id}`, 'expired', 'EX', 60);
    try {
      expect(
        (await doctor.agent.post(`/api/v1/visits/${v.id}/orders`).send({ items: [{ serviceId: m.cbc!.id }] }))
          .status,
      ).toBe(403);
      const dx = await start(doctor.agent, v.id, 'diagnosis', {
        entries: [{ text: 'Cough', type: 'primary', certainty: 'confirmed' }],
      });
      expect(dx.status).toBe(201);
      expect((await sign(doctor.agent, dx.body)).status).toBe(200);
      expect((await pharmacist.get(`/api/v1/clinical-documents/${d.id}/pdf`)).status).toBe(200);
    } finally {
      await redis.del(`subscription-status:${tenant.id}`);
    }

    expect(t.app.get(PatientLinkRegistry).list()).toEqual(expect.arrayContaining(['service_orders']));
    const timeline = await api().get(`/api/v1/patients/${v.patientId}/timeline`);
    expect(timeline.body.data.map((e: { action: string }) => e.action)).toEqual(
      expect.arrayContaining(['service_order.created', 'clinical_document.signed']),
    );
  });
});
