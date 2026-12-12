import type Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PatientLinkRegistry } from '../../src/modules/patients';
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
 * Phase 10 acceptance (docs/phases/PHASE_10_EMR.md, AC-01…AC-08). The branch time zone is chosen so that local
 * time is about 06:00 when the run starts (as in the Phase 08–09 tests); doctors work 00:00–23:45 every day.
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
let reception: Agent;
let nurse: Agent;
let billing: Agent;
let head: Agent;
let template: { publishedId: string; draftId: string };

type Doc = {
  id: string;
  documentId: string;
  versionNo: number;
  status: string;
  version: number;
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

async function setupDoctor(): Promise<Doctor> {
  const d = await addUser(
    t,
    tenant.id,
    [{ roleKey: 'doctor', scopeType: 'branch', scopeId: tenant.branchId }],
    { isPrescriber: true },
  );
  const profile = await api()
    .put(`/api/v1/doctors/${d.membershipId}/profile`)
    .send({ registrationCouncil: 'State Medical Council', registrationNumber: `R${word()}` });
  if (profile.status !== 200) throw new Error(`profile ${profile.status}`);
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

async function patient() {
  return (await create(api(), '/api/v1/patients', {
    branchId: tenant.branchId,
    name: `${word()} ${word()}`,
    sex: 'female',
    ageYears: 40,
  })) as { id: string };
}

async function visit(id: string) {
  return (await api().get(`/api/v1/visits/${id}`)).body as { id: string; version: number; status: string };
}

/** A walk-in visit, started by its doctor unless `start` is false. */
async function newVisit(start = true, doctorId = doctor.membershipId, patientId?: string) {
  const p = patientId ?? (await patient()).id;
  const res = await reception
    .post('/api/v1/queue/walk-in')
    .send({ branchId: tenant.branchId, doctorId, patientId: p });
  if (res.status !== 201) throw new Error(`walk-in ${res.status} ${JSON.stringify(res.body)}`);
  const id = res.body.encounterId as string;
  if (start) {
    const as = doctorId === doctor.membershipId ? doctor.agent : doctor2.agent;
    const s = await as.post(`/api/v1/visits/${id}/start`).set(ifMatch((await visit(id)).version));
    if (s.status !== 200) throw new Error(`start ${s.status} ${JSON.stringify(s.body)}`);
  }
  return { id, patientId: p };
}

const note = (as: Agent, visitId: string, content: Record<string, unknown> = {}) =>
  as.post(`/api/v1/visits/${visitId}/documents`).send({ kind: 'consultation_note', content });
const sign = (as: Agent, d: Doc) =>
  as.post(`/api/v1/clinical-documents/${d.id}/sign`).set(ifMatch(d.version));
const docsOf = async (visitId: string) =>
  (await api().get(`/api/v1/visits/${visitId}/documents`)).body.data as Doc[];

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
  const role = async (roleKey: string) =>
    (await addUser(t, tenant.id, [{ roleKey, scopeType: 'branch', scopeId: tenant.branchId }])).agent;
  reception = await role('receptionist');
  billing = await role('billing_executive');
  nurse = await role('nurse');
  head = await role('department_head');

  // An organization template (none are shipped): published version 1 and a newer draft.
  const tpl = await create(api(), '/api/v1/clinical-templates', {
    code: `T${word().toUpperCase()}`,
    name: 'Knee examination',
    kind: 'examination',
  });
  const draft = tpl.versions[0];
  const saved = await api()
    .put(`/api/v1/template-versions/${draft.id}`)
    .set(ifMatch(draft.version))
    .send({
      definition: {
        sections: [
          {
            id: 'knee',
            title: 'Knee',
            fields: [
              { id: 'side', label: 'Side', type: 'select', required: true, options: ['Left', 'Right'] },
              { id: 'swelling', label: 'Swelling', type: 'checkbox' },
              { id: 'flexion', label: 'Flexion', type: 'number', unit: '°', min: 0, max: 160 },
            ],
          },
        ],
      },
    });
  const v1 = saved.body.versions[0];
  await api().post(`/api/v1/template-versions/${v1.id}/publish`).set(ifMatch(v1.version));
  const v2 = await api().post(`/api/v1/clinical-templates/${tpl.id}/drafts`);
  template = { publishedId: v1.id, draftId: v2.body.versions[0].id };
});
afterAll(async () => t.close());

describe('AC-01 vitals', () => {
  it('records signed vitals with plausibility checks, BMI and flags only from configured ranges', async () => {
    const v = await newVisit(false);
    // Pre-consult vitals by the nurse while the patient waits (R10-7).
    const res = await nurse.post(`/api/v1/visits/${v.id}/vitals`).send({
      values: {
        temperatureC: 38.4,
        pulsePerMin: 96,
        systolicMmHg: 150,
        diastolicMmHg: 95,
        heightCm: 160,
        weightKg: 64,
      },
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      kind: 'vitals',
      status: 'final',
      bmi: 25,
      flags: {},
      contentSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    for (const values of [
      {},
      { pulsePerMin: 400 },
      { systolicMmHg: 80, diastolicMmHg: 90 },
      { systolicMmHg: 120 },
      { pulse: 80 },
    ])
      expect((await nurse.post(`/api/v1/visits/${v.id}/vitals`).send({ values })).status).toBe(422);
    // Reception and billing cannot record or read vitals.
    expect(
      (await reception.post(`/api/v1/visits/${v.id}/vitals`).send({ values: { pulsePerMin: 80 } })).status,
    ).toBe(403);
    expect((await billing.get(`/api/v1/visits/${v.id}/documents`)).status).toBe(403);

    // Ranges are the organization's; flags appear only once they are set.
    await setting('clinical.vitalRanges', {
      temperatureC: { high: 37.5 },
      systolicMmHg: { low: 90, high: 140 },
    });
    await setting('clinical.temperatureUnit', 'F');
    const docs = await docsOf(v.id);
    expect(docs[0]!.flags).toEqual({ temperatureC: 'high', systolicMmHg: 'high' });
    const s = await nurse.get(`/api/v1/clinical-settings/${tenant.branchId}`);
    expect(s.body).toEqual({
      temperatureUnit: 'F',
      vitalRanges: { temperatureC: { high: 37.5 }, systolicMmHg: { low: 90, high: 140 } },
    });
    await setting('clinical.vitalRanges', {});
    await setting('clinical.temperatureUnit', 'C');
  });
});

describe('AC-02 consultation note', () => {
  it('lets only the visit’s doctor write; drafts need If-Match; signing hashes and locks the row', async () => {
    const v = await newVisit();
    expect((await note(doctor2.agent, v.id)).status).toBe(409);
    expect((await note(nurse, v.id)).status).toBe(403);
    const created = await note(doctor.agent, v.id, {
      complaints: [{ text: 'Knee pain', duration: '2 weeks' }],
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      status: 'draft',
      versionNo: 1,
      title: 'Consultation note',
      isMine: true,
    });
    const second = await note(doctor.agent, v.id);
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('note_exists');

    const d = created.body as Doc;
    expect(
      (await doctor.agent.patch(`/api/v1/clinical-documents/${d.id}`).send({ content: { hpi: 'x' } })).status,
    ).toBe(428);
    const edited = await doctor.agent
      .patch(`/api/v1/clinical-documents/${d.id}`)
      .set(ifMatch(d.version))
      .send({
        content: {
          complaints: [{ text: 'Knee pain', duration: '2 weeks' }],
          hpi: 'Pain on climbing stairs.',
          examination: 'Tender medial joint line.',
          assessment: 'Likely strain.',
          plan: 'Rest and review.',
        },
      });
    expect(edited.status).toBe(200);
    expect(
      (
        await doctor.agent
          .patch(`/api/v1/clinical-documents/${d.id}`)
          .set(ifMatch(d.version))
          .send({ content: {} })
      ).status,
    ).toBe(412);
    // Only the author edits and signs (R10-6).
    expect((await sign(doctor2.agent, edited.body)).status).toBe(409);
    const signed = await sign(doctor.agent, edited.body);
    expect(signed.status).toBe(200);
    expect(signed.body).toMatchObject({ status: 'final', signedAt: expect.any(String) });
    expect(signed.body.contentSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(
      (
        await doctor.agent
          .patch(`/api/v1/clinical-documents/${d.id}`)
          .set(ifMatch(signed.body.version))
          .send({ content: { hpi: 'changed' } })
      ).status,
    ).toBe(409);
    // CD-02 in the database too.
    await expect(
      withAdmin((c) =>
        c.query(`UPDATE app.clinical_documents SET content = '{}'::jsonb WHERE id = $1`, [d.id]),
      ),
    ).rejects.toThrow(/finalized record/);
    await expect(
      withAdmin((c) => c.query(`DELETE FROM app.clinical_documents WHERE id = $1`, [d.id])),
    ).rejects.toThrow();
  });

  it('refuses to sign an empty note', async () => {
    const v = await newVisit();
    const d = (await note(doctor.agent, v.id)).body as Doc;
    const res = await sign(doctor.agent, d);
    expect(res.status).toBe(422);
  });
});

describe('AC-03 amend, addendum, discard', () => {
  it('amends into version 2, keeps version 1, takes addenda from another doctor and discards drafts', async () => {
    const v = await newVisit();
    const d = (await note(doctor.agent, v.id, { complaints: [{ text: 'Cough' }], assessment: 'Viral' }))
      .body as Doc;
    const s = (await sign(doctor.agent, d)).body as Doc;

    const noReason = await doctor.agent
      .post(`/api/v1/clinical-documents/${s.id}/amend`)
      .set(ifMatch(s.version))
      .send({ content: s.content });
    expect(noReason.status).toBe(422);
    const unchanged = await doctor.agent
      .post(`/api/v1/clinical-documents/${s.id}/amend`)
      .set(ifMatch(s.version))
      .send({ reason: 'No change', content: s.content });
    expect(unchanged.status).toBe(422);
    expect(
      (
        await doctor2.agent
          .post(`/api/v1/clinical-documents/${s.id}/amend`)
          .set(ifMatch(s.version))
          .send({ reason: 'Not mine', content: { complaints: [{ text: 'Fever' }] } })
      ).status,
    ).toBe(409);
    const amended = await doctor.agent
      .post(`/api/v1/clinical-documents/${s.id}/amend`)
      .set(ifMatch(s.version))
      .send({ reason: 'Wrong assessment recorded', content: { ...s.content, assessment: 'Bacterial' } });
    expect(amended.status).toBe(201);
    expect(amended.body).toMatchObject({
      versionNo: 2,
      documentId: s.documentId,
      status: 'final',
      amendReason: 'Wrong assessment recorded',
    });
    const history = await api().get(`/api/v1/clinical-documents/${amended.body.id}`);
    expect(history.body.versions.map((x: Doc) => [x.versionNo, x.status])).toEqual([
      [1, 'superseded'],
      [2, 'final'],
    ]);
    expect(history.body.versions[0].content.assessment).toBe('Viral');
    expect((await docsOf(v.id)).map((x) => x.id)).toEqual([amended.body.id]);

    const add = await doctor2.agent
      .post(`/api/v1/clinical-documents/${amended.body.id}/addenda`)
      .send({ text: 'Seen in passing: agree.' });
    expect(add.status).toBe(201);
    expect(add.body.addenda).toEqual([
      expect.objectContaining({
        text: 'Seen in passing: agree.',
        author: expect.objectContaining({ id: doctor2.membershipId }),
      }),
    ]);
    expect(
      (await nurse.post(`/api/v1/clinical-documents/${amended.body.id}/addenda`).send({ text: 'x' })).status,
    ).toBe(403);
    // Discard a template draft.
    const tdraft = await doctor.agent
      .post(`/api/v1/visits/${v.id}/documents`)
      .send({ kind: 'template_note', templateVersionId: template.publishedId, content: { values: {} } });
    const discarded = await doctor.agent
      .post(`/api/v1/clinical-documents/${tdraft.body.id}/discard`)
      .set(ifMatch(tdraft.body.version))
      .send({ reason: 'Started by mistake' });
    expect(discarded.body).toMatchObject({ status: 'discarded', discardReason: 'Started by mistake' });
    expect((await docsOf(v.id)).map((x) => x.id)).not.toContain(tdraft.body.id);
  });
});

describe('AC-04 template notes', () => {
  it('validates answers against the published version and refuses drafts', async () => {
    const v = await newVisit();
    const fromDraft = await doctor.agent
      .post(`/api/v1/visits/${v.id}/documents`)
      .send({ kind: 'template_note', templateVersionId: template.draftId, content: { values: {} } });
    expect(fromDraft.status).toBe(422);
    const bad = await doctor.agent.post(`/api/v1/visits/${v.id}/documents`).send({
      kind: 'template_note',
      templateVersionId: template.publishedId,
      content: { values: { side: 'Middle', flexion: 200 } },
    });
    expect(bad.status).toBe(422);
    expect(bad.body.errors.map((e: { field: string }) => e.field)).toEqual([
      'content.values.side',
      'content.values.flexion',
    ]);
    const d = await doctor.agent.post(`/api/v1/visits/${v.id}/documents`).send({
      kind: 'template_note',
      templateVersionId: template.publishedId,
      content: { values: { swelling: true } },
    });
    expect(d.status).toBe(201);
    expect(d.body).toMatchObject({
      title: 'Knee examination',
      template: { versionId: template.publishedId, number: 1 },
    });
    // Required answers are needed to sign.
    expect((await sign(doctor.agent, d.body)).status).toBe(422);
    const filled = await doctor.agent
      .patch(`/api/v1/clinical-documents/${d.body.id}`)
      .set(ifMatch(d.body.version))
      .send({ content: { values: { swelling: true, side: 'Left', flexion: 110 } } });
    expect((await sign(doctor.agent, filled.body)).status).toBe(200);
  });
});

describe('AC-05 visit completion and visit end', () => {
  it('needs a reason to complete with drafts; cancel discards drafts; entered in error takes documents', async () => {
    const v = await newVisit();
    await note(doctor.agent, v.id, { complaints: [{ text: 'Headache' }] });
    const complete = async (body: Record<string, unknown>) =>
      doctor.agent
        .post(`/api/v1/visits/${v.id}/complete`)
        .set(ifMatch((await visit(v.id)).version))
        .send(body);
    const refused = await complete({ followUp: { kind: 'none' } });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'drafts_open', drafts: 1 });
    const done = await complete({
      followUp: { kind: 'none' },
      draftsReason: 'Awaiting old records to finish note',
    });
    expect(done.status).toBe(200);
    expect((await docsOf(v.id))[0]!.status).toBe('draft');
    // After the visit: no new documents, but the draft can still be signed.
    expect((await note(doctor.agent, v.id, { complaints: [{ text: 'x' }] })).status).toBe(409);
    expect(
      (await nurse.post(`/api/v1/visits/${v.id}/vitals`).send({ values: { pulsePerMin: 70 } })).status,
    ).toBe(409);
    expect((await sign(doctor.agent, (await docsOf(v.id))[0]!)).status).toBe(200);

    // Cancel before the consultation: draft-free vitals stay; drafts would be discarded.
    const c = await newVisit(false);
    await nurse.post(`/api/v1/visits/${c.id}/vitals`).send({ values: { pulsePerMin: 72 } });
    const cancel = await reception
      .post(`/api/v1/visits/${c.id}/cancel`)
      .set(ifMatch((await visit(c.id)).version))
      .send({ reason: 'Left before being seen' });
    expect(cancel.status).toBe(200);
    expect((await docsOf(c.id)).map((x) => x.status)).toEqual(['final']);

    // Entered in error (wrong patient): documents are marked too (R10-10).
    const e = await newVisit(false);
    await nurse.post(`/api/v1/visits/${e.id}/vitals`).send({ values: { pulsePerMin: 72 } });
    const err = await reception
      .post(`/api/v1/visits/${e.id}/entered-in-error`)
      .set(ifMatch((await visit(e.id)).version))
      .send({ reason: 'Wrong patient chosen' });
    expect(err.status).toBe(200);
    expect(await docsOf(e.id)).toEqual([
      expect.objectContaining({
        status: 'entered_in_error',
        errorReason: 'Visit entered in error: Wrong patient chosen',
      }),
    ]);
  });
});

describe('AC-06 entered in error', () => {
  it('needs a second person with clinical_document:void and a reason', async () => {
    const v = await newVisit();
    const vit = (await nurse.post(`/api/v1/visits/${v.id}/vitals`).send({ values: { weightKg: 70 } }))
      .body as Doc;
    const path = `/api/v1/clinical-documents/${vit.id}/entered-in-error`;
    expect((await nurse.post(path).set(ifMatch(vit.version)).send({ reason: 'Wrong patient' })).status).toBe(
      403,
    );
    expect(
      (await doctor.agent.post(path).set(ifMatch(vit.version)).send({ reason: 'Wrong patient' })).status,
    ).toBe(403);
    expect((await head.post(path).set(ifMatch(vit.version)).send({})).status).toBe(422);
    const ok = await head
      .post(path)
      .set(ifMatch(vit.version))
      .send({ reason: 'Recorded for the wrong patient' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({
      status: 'entered_in_error',
      errorReason: 'Recorded for the wrong patient',
    });
    // Not on one's own record, even with the permission (the owner holds every permission).
    const own = (
      await api()
        .post(`/api/v1/visits/${v.id}/vitals`)
        .send({ values: { weightKg: 71 } })
    ).body as Doc;
    const self = await api()
      .post(`/api/v1/clinical-documents/${own.id}/entered-in-error`)
      .set(ifMatch(own.version))
      .send({ reason: 'Own record' });
    expect(self.status).toBe(409);
    expect(self.body.code).toBe('own_record');
    // The author corrects own vitals by amendment instead.
    const vit2 = (await nurse.post(`/api/v1/visits/${v.id}/vitals`).send({ values: { weightKg: 7 } }))
      .body as Doc;
    const fixed = await nurse
      .post(`/api/v1/clinical-documents/${vit2.id}/amend`)
      .set(ifMatch(vit2.version))
      .send({ reason: 'Typing error', content: { weightKg: 70 } });
    expect(fixed.status).toBe(201);
    expect(fixed.body).toMatchObject({ versionNo: 2, content: { weightKg: 70 } });
  });
});

describe('AC-07 attachments, chart, merge and timeline', () => {
  it('links uploads to the visit and shows signed documents across visits', async () => {
    const first = await newVisit();
    await nurse.post(`/api/v1/visits/${first.id}/vitals`).send({ values: { pulsePerMin: 80 } });
    await note(doctor.agent, first.id, { complaints: [{ text: 'Not signed' }] });
    await doctor.agent
      .post(`/api/v1/visits/${first.id}/complete`)
      .set(ifMatch((await visit(first.id)).version))
      .send({ followUp: { kind: 'none' }, draftsReason: 'To finish later' });
    const second = await newVisit(true, doctor2.membershipId, first.patientId);
    const vit = await nurse.post(`/api/v1/visits/${second.id}/vitals`).send({ values: { pulsePerMin: 88 } });
    expect(vit.status).toBe(201);
    const d = (await note(doctor2.agent, second.id, { complaints: [{ text: 'Review' }] })).body as Doc;
    expect((await sign(doctor2.agent, d)).status).toBe(200);
    // A draft from another visit is not in the chart.
    const chart = await doctor.agent.get(`/api/v1/patients/${first.patientId}/clinical-documents`);
    expect(chart.status).toBe(200);
    expect(chart.body.data.every((x: Doc) => x.status === 'final')).toBe(true);
    expect(chart.body.data).toHaveLength(3);
    expect(chart.body.data.map((x: Doc) => x.kind)).toEqual(
      expect.arrayContaining(['vitals', 'consultation_note']),
    );
    const vitalsOnly = await doctor.agent
      .get(`/api/v1/patients/${first.patientId}/clinical-documents`)
      .query({ kind: 'vitals' });
    expect(vitalsOnly.body.data.every((x: Doc) => x.kind === 'vitals')).toBe(true);
    expect((await billing.get(`/api/v1/patients/${first.patientId}/clinical-documents`)).status).toBe(403);

    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    );
    const up = await doctor.agent
      .post(`/api/v1/patients/${first.patientId}/documents`)
      .field('branchId', tenant.branchId)
      .field('category', 'imaging')
      .field('title', 'Knee X-ray')
      .field('encounterId', second.id)
      .attach('file', png, 'knee.png');
    expect(up.status).toBe(201);
    expect(up.body.encounterId).toBe(second.id);
    const other = await patient();
    const wrong = await doctor.agent
      .post(`/api/v1/patients/${other.id}/documents`)
      .field('branchId', tenant.branchId)
      .field('category', 'imaging')
      .field('title', 'Knee X-ray')
      .field('encounterId', second.id)
      .attach('file', png, 'knee.png');
    expect(wrong.status).toBe(422);

    expect(t.app.get(PatientLinkRegistry).list()).toContain('clinical_documents');
    const timeline = await api().get(`/api/v1/patients/${first.patientId}/timeline`);
    expect(timeline.body.data.map((e: { action: string }) => e.action)).toEqual(
      expect.arrayContaining(['clinical_document.signed']),
    );
  });
});

describe('AC-08 isolation and read-only subscription', () => {
  it('keeps other organizations out and documentation working in read-only states', async () => {
    const v = await newVisit();
    const d = (await note(doctor.agent, v.id, { complaints: [{ text: 'Rash' }] })).body as Doc;
    const other = await registerTenant(t, tenantInput());
    expect((await t.tenant(other.id).get(`/api/v1/clinical-documents/${d.id}`)).status).toBe(404);
    expect((await t.tenant(other.id).get(`/api/v1/visits/${v.id}/documents`)).status).toBe(404);

    const redis = t.app.get<Redis>(REDIS);
    await redis.set(`subscription-status:${tenant.id}`, 'expired', 'EX', 60);
    try {
      expect(
        (await nurse.post(`/api/v1/visits/${v.id}/vitals`).send({ values: { pulsePerMin: 70 } })).status,
      ).toBe(201);
      expect((await sign(doctor.agent, d)).status).toBe(200);
    } finally {
      await redis.del(`subscription-status:${tenant.id}`);
    }
  });
});
