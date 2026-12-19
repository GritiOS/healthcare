import { constants, generateKeyPairSync, privateDecrypt } from 'node:crypto';
import { createServer, IncomingMessage, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decrypt, encrypt, generateKeyMaterial } from '../../src/modules/interop/domain/abdm-crypto';
import { jweDecrypt, jweEncrypt } from '../../src/modules/interop/domain/gateways';
import {
  addUser,
  Agent,
  agent as bare,
  createTestApp,
  ifMatch,
  registerTenant,
  RegisteredTenant,
  tenantInput,
  TestApp,
  withAdmin,
} from '../helpers/app';

/**
 * Phase 16D acceptance (docs/phases/PHASE_16_ENTERPRISE_INTEGRATIONS.md §8, AC-D1…AC-D6; rules IO-01, IO-02): FHIR
 * read and export, ABDM linking and consented sharing (HIP) and requests (HIU), the HL7 laboratory interface, image
 * archive links, NHCX claim bundles and submissions, and permissions, isolation and entitlement. One local server
 * stands in for the ABDM gateway and ABHA service, an HIU's data-push endpoint, a DICOMweb archive and the claims
 * exchange. The browser test is e2e/tests/phase16d.spec.ts (AC-D7).
 */

let t: TestApp;
let tenant: RegisteredTenant;
let other: RegisteredTenant;
const api = () => t.tenant(tenant.id);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const m: Json = {};
const word = () =>
  Array.from({ length: 7 }, (_, i) =>
    String.fromCharCode((i ? 97 : 65) + Math.floor(Math.random() * 26)),
  ).join('');

async function ok(res: { status: number; body: unknown }, status: number, what: string) {
  if (res.status !== status) throw new Error(`${what} ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as Json;
}
const create = async (as: Agent, path: string, body: Record<string, unknown> = {}, status = 201) =>
  ok(await as.post(path).send(body), status, path);
const override = (tenantId: string, key: string, value: unknown) =>
  withAdmin((c) =>
    c.query(
      `INSERT INTO platform.entitlement_overrides (id, tenant_id, key, value, reason, approved_by)
       VALUES (gen_random_uuid(), $1, $2, $3, 'test', gen_random_uuid())`,
      [tenantId, key, JSON.stringify(value)],
    ),
  );
const revoke = (tenantId: string, key: string) =>
  withAdmin((c) =>
    c.query(
      `UPDATE platform.entitlement_overrides SET revoked_at = now() WHERE tenant_id = $1 AND key = $2`,
      [tenantId, key],
    ),
  );

// ------------------------------------------------------------------------------------------------ local services
const abhaKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const payerKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const hospitalKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = (k: ReturnType<typeof generateKeyPairSync>['privateKey']) =>
  k.export({ type: 'pkcs8', format: 'pem' }).toString();
const stub = {
  server: null as Server | null,
  base: '',
  gateway: [] as { path: string; headers: IncomingMessage['headers']; body: Json }[],
  pushes: [] as Json[],
  nhcx: [] as { path: string; body: Json }[],
  studies: new Map<string, string>(),
};
const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => resolve(s));
  });
const lastCall = (path: string) => [...stub.gateway].reverse().find((g) => g.path === path);

beforeAll(async () => {
  stub.server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const json = (status: number, payload: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    const url = new URL(req.url ?? '/', 'http://x');
    const body = raw && raw.startsWith('{') ? (JSON.parse(raw) as Json) : {};
    if (url.pathname === '/api/hiecm/gateway/v3/sessions')
      return body.clientSecret === 'abdm-secret'
        ? json(200, { accessToken: 'gw-token', expiresIn: 1200 })
        : json(401, {});
    if (url.pathname.startsWith('/api/hiecm/')) {
      if (req.headers.authorization !== 'Bearer gw-token') return json(401, {});
      stub.gateway.push({ path: url.pathname, headers: req.headers, body });
      return json(202, {});
    }
    if (url.pathname === '/v3/profile/public/certificate')
      return json(200, {
        publicKey: abhaKeys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
      });
    if (url.pathname === '/v3/profile/login/request/otp')
      return json(200, { txnId: 'txn-1', message: 'OTP sent' });
    if (url.pathname === '/v3/profile/login/verify') {
      const otp = privateDecrypt(
        { key: abhaKeys.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' },
        Buffer.from(body.authData.otp.otpValue, 'base64'),
      ).toString();
      if (otp !== '123456') return json(401, { message: 'Invalid OTP' });
      return json(200, {
        token: 'x',
        accounts: [
          {
            ABHANumber: '91-1234-5678-9012',
            preferredAbhaAddress: m.abhaAddress,
            name: m.patientName,
            gender: 'M',
            yearOfBirth: '1974',
          },
        ],
      });
    }
    if (url.pathname === '/hiu/push') {
      stub.pushes.push(body);
      return json(202, {});
    }
    if (url.pathname === '/dicomweb/studies') {
      const acc = url.searchParams.get('AccessionNumber');
      if (!acc) return json(200, []);
      const uid = stub.studies.get(acc);
      return json(200, uid ? [{ '0020000D': { vr: 'UI', Value: [uid] } }] : []);
    }
    if (url.pathname === '/nhcx/participant/auth/token/generate')
      return json(200, { access_token: 'hcx-token' });
    if (url.pathname === '/nhcx/participant/search')
      return json(200, {
        participants: [
          { encryption_cert: payerKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString() },
        ],
      });
    if (url.pathname.startsWith('/nhcx/')) {
      stub.nhcx.push({ path: url.pathname, body });
      return json(202, { api_call_id: 'x' });
    }
    json(404, {});
  });
  await new Promise<void>((resolve) => stub.server!.listen(0, '127.0.0.1', resolve));
  stub.base = `http://127.0.0.1:${(stub.server!.address() as AddressInfo).port}`;
  t = await createTestApp({
    INTEGRATION_ABDM_URL: stub.base,
    INTEGRATION_ABHA_URL: stub.base,
    INTEGRATION_NHCX_URL: `${stub.base}/nhcx`,
    WEBHOOKS_ALLOW_PRIVATE: 'true',
    API_PUBLIC_URL: 'https://api.hospital.test',
  });
  tenant = await registerTenant(t, tenantInput());
  other = await registerTenant(t, tenantInput());
  await ok(
    await api()
      .put(`/api/v1/branches/${tenant.branchId}/hours`)
      .send({
        sessions: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt: '00:00', closesAt: '23:59' })),
      }),
    200,
    'hours',
  );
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
  m.doctor = d;
  const role = async (roleKey: string) =>
    (await addUser(t, tenant.id, [{ roleKey, scopeType: 'branch', scopeId: tenant.branchId }])).agent;
  m.reception = await role('receptionist');
  m.nurse = await role('nurse');
  m.tech = await role('lab_technician');
  m.pathologist = await role('pathologist');
  m.radTech = await role('radiology_technician');
  m.insurance = await role('insurance_executive');
  m.records = await role('medical_records_officer');

  const master = (resource: string, body: Json) => create(api(), `/api/v1/masters/${resource}`, body);
  const tax = await master('tax-codes', { code: `G${word()}`, name: 'Exempt', rateBp: 0, sacHsn: '999311' });
  const cat = await master('service-categories', { code: `C${word()}`, name: 'Investigations' });
  const service = (code: string, name: string, kind: string) =>
    master('services', {
      code: `${code}${word()}`.slice(0, 20).toUpperCase(),
      name,
      kind,
      categoryId: cat.id,
      taxCodeId: tax.id,
    });
  m.cbc = await service('CBC', 'Blood count', 'lab');
  m.xray = await service('XR', 'X-ray chest', 'radiology');
  const draft = await create(m.pathologist, `/api/v1/services/${m.cbc.id}/investigation-definitions`, {});
  const saved = await ok(
    await m.pathologist
      .put(`/api/v1/investigation-definitions/${draft.id}`)
      .set(ifMatch(draft.version))
      .send({
        definition: {
          kind: 'lab',
          sampleType: 'Blood',
          parameters: [
            {
              code: 'HB',
              name: 'Haemoglobin',
              type: 'numeric',
              unit: 'g/dL',
              ranges: [{ low: 12, high: 16 }],
            },
            {
              code: 'WBC',
              name: 'White cells',
              type: 'numeric',
              unit: '10^3/uL',
              ranges: [{ low: 4, high: 11 }],
            },
            { code: 'BG', name: 'Blood group', type: 'choice', choices: ['A', 'B', 'AB', 'O'], ranges: [] },
          ],
        },
      }),
    200,
    'definition',
  );
  await ok(
    await m.pathologist
      .post(`/api/v1/investigation-definitions/${saved.id}/publish`)
      .set(ifMatch(saved.version)),
    200,
    'publish',
  );

  // A visit with signed vitals, diagnosis and prescription, and a lab order whose sample is received.
  m.patientName = `${word()} ${word()}`;
  m.abhaAddress = `${word().toLowerCase()}.${word().toLowerCase()}@sbx`;
  const created = await create(api(), '/api/v1/patients', {
    branchId: tenant.branchId,
    name: m.patientName,
    sex: 'male',
    birthDate: '1974-05-02',
  });
  m.patient = await ok(await api().get(`/api/v1/patients/${created.id}`), 200, 'patient');
  const walk = await ok(
    await m.reception
      .post('/api/v1/queue/walk-in')
      .send({ branchId: tenant.branchId, doctorId: d.membershipId, patientId: m.patient.id }),
    201,
    'walk-in',
  );
  m.visitId = walk.encounterId;
  const visit = await ok(await api().get(`/api/v1/visits/${m.visitId}`), 200, 'visit');
  await ok(await d.agent.post(`/api/v1/visits/${m.visitId}/start`).set(ifMatch(visit.version)), 200, 'start');
  await create(m.nurse, `/api/v1/visits/${m.visitId}/vitals`, {
    values: { temperatureC: 38.4, pulsePerMin: 96 },
  });
  const sign = async (kind: string, content: Json) => {
    const doc = await create(d.agent, `/api/v1/visits/${m.visitId}/documents`, { kind, content });
    return ok(
      await d.agent.post(`/api/v1/clinical-documents/${doc.id}/sign`).set(ifMatch(doc.version)).send({}),
      200,
      `sign ${kind}`,
    );
  };
  m.diagnosis = await sign('diagnosis', {
    entries: [{ text: 'Viral fever', type: 'primary', certainty: 'provisional' }],
  });
  m.prescription = await sign('prescription', {
    items: [
      {
        genericName: 'Paracetamol',
        strength: '500 mg',
        form: 'tablet',
        dose: '1 tablet',
        frequency: 'three times a day',
        duration: { value: 3, unit: 'days' },
      },
    ],
  });
  const orders = await create(m.reception, `/api/v1/visits/${m.visitId}/orders`, {
    items: [
      { serviceId: m.cbc.id },
      { serviceId: m.cbc.id },
      { serviceId: m.cbc.id },
      { serviceId: m.xray.id },
    ],
  });
  m.labOrders = orders.data.filter((o: Json) => o.service.id === m.cbc.id);
  m.xrayOrder = orders.data.find((o: Json) => o.service.id === m.xray.id);
  m.specimens = [];
  for (const o of m.labOrders) {
    const col = await create(m.nurse, '/api/v1/lab/collect', { orderIds: [o.id] });
    const sp = col.data[0];
    await ok(
      await m.tech.post(`/api/v1/specimens/${sp.id}/receive`).set(ifMatch(sp.version)),
      200,
      'receive',
    );
    m.specimens.push(sp);
  }
});

afterAll(async () => {
  await t.close();
  await new Promise<void>((resolve) => stub.server!.close(() => resolve()));
});

const oru = (control: string, specimen: string, obx: string[]) =>
  [
    `MSH|^~\\&|XL200|MAIN LAB|HMS|CITY|20261219101500||ORU^R01^ORU_R01|${control}|P|2.5.1`,
    'PID|1||UH^^^HMS^MR||TEST',
    `OBR|1||${specimen}|CBC^Blood count|||20261219093000`,
    ...obx,
  ].join('\r');

describe('AC-D3 laboratory interface', () => {
  it('registers analyzers with code maps (lab set-up permission, branch scope)', async () => {
    const body = {
      branchId: tenant.branchId,
      code: 'XL200',
      name: 'Haematology analyzer',
      codeMap: { HGB: 'HB', WBC: 'WBC', ABO: 'BG' },
    };
    expect((await m.tech.post('/api/v1/lab/analyzers').send(body)).status).toBe(403);
    m.analyzer = await create(m.pathologist, '/api/v1/lab/analyzers', body);
    expect(m.analyzer).toMatchObject({ code: 'XL200', codeMap: { HGB: 'HB' }, lastMessageAt: null });
    expect((await m.pathologist.post('/api/v1/lab/analyzers').send(body)).status).toBe(409);
    const list = await ok(await m.tech.get('/api/v1/lab/analyzers'), 200, 'list');
    expect(list.data.map((a: Json) => a.code)).toEqual(['XL200']);
    expect((await m.reception.get('/api/v1/lab/analyzers')).status).toBe(403);
  });

  it('enters matched results for verification (IO-02), skips what does not match and acknowledges', async () => {
    const sp = m.specimens[0];
    const res = await ok(
      await m.tech.post(`/api/v1/lab/analyzers/${m.analyzer.id}/messages`).send({
        message: `\u000b${oru('M-1', sp.number, [
          'OBX|1|NM|HGB^Haemoglobin||10.4|g/dL|12-16|L|||F',
          'OBX|2|NM|WBC^White cells||7.2|10*3/uL|4-11|N|||F',
          'OBX|3|NM|PLT^Platelets||250|10*3/uL||||F',
          'OBX|4|NM|HGB^Again||11.0|g/dL||||X',
          'OBX|5|CWE|ABO^Blood group||Z^Unknown||||||F',
        ])}\u001c\r`,
      }),
      200,
      'upload',
    );
    expect(res).toMatchObject({ outcome: 'partial', messageControlId: 'M-1', specimenNumber: sp.number });
    expect(res.entered).toHaveLength(1);
    expect(res.entered[0]).toMatchObject({ orderId: m.labOrders[0].id, status: 'entered', values: 2 });
    expect(res.skipped.map((s: Json) => s.code).sort()).toEqual(['ABO', 'HGB', 'PLT']);
    expect(res.ack).toMatch(/^MSH\|.*ACK\^R01\^ACK.*\rMSA\|AA\|M-1\|/);
    m.labResultId = res.entered[0].resultId;
    const form = await ok(await m.tech.get(`/api/v1/orders/${m.labOrders[0].id}/result-form`), 200, 'form');
    const r = (form.versions as Json[]).find((x) => x.id === m.labResultId)!;
    // Entered, not verified: a person verifies.
    expect(r.status).toBe('entered');
    expect(r.content.values.find((v: Json) => v.code === 'HB')).toMatchObject({ value: 10.4, flag: 'low' });
  });

  it('takes a message once, answers AE when no sample matches, and refuses non-results', async () => {
    const sp = m.specimens[0];
    const again = await ok(
      await m.tech
        .post(`/api/v1/lab/analyzers/${m.analyzer.id}/messages`)
        .send({ message: oru('M-1', sp.number, ['OBX|1|NM|HGB^Haemoglobin||10.4|g/dL||||F']) }),
      200,
      'duplicate',
    );
    expect(again).toMatchObject({ outcome: 'duplicate', entered: [] });
    const none = await ok(
      await m.tech
        .post(`/api/v1/lab/analyzers/${m.analyzer.id}/messages`)
        .send({ message: oru('M-2', 'NO-SUCH', ['OBX|1|NM|HGB^Haemoglobin||10.4|g/dL||||F']) }),
      200,
      'unmatched',
    );
    expect(none.outcome).toBe('unmatched');
    expect(none.ack).toContain('MSA|AE|M-2|');
    const bad = await m.tech
      .post(`/api/v1/lab/analyzers/${m.analyzer.id}/messages`)
      .send({ message: 'MSH|^~\\&|X|Y|Z|W|20261219||ADT^A01|C1|P|2.5' });
    expect(bad.status).toBe(422);
    expect(bad.body.ack).toContain('MSA|AR|');
    const log = await ok(await m.tech.get(`/api/v1/lab/analyzers/${m.analyzer.id}/messages`), 200, 'log');
    expect(log.data.map((x: Json) => x.outcome)).toEqual(['unmatched', 'duplicate', 'partial']);
  });

  it('writes ORM^O01 work lists of the samples waiting for the analyzer', async () => {
    const res = await m.tech.get(`/api/v1/lab/analyzers/${m.analyzer.id}/worklist`);
    expect(res.status).toBe(200);
    const text = res.text as string;
    expect(text).toContain('ORM^O01^ORM_O01');
    expect(text).toContain(m.specimens[1].number);
    // The first sample has its result in work, so it is not asked for again.
    expect(text).not.toContain(`|${m.specimens[0].number}|`);
    expect(text).toMatch(/OBR\|1\|[^|]+\|[^|]+\|HGB\^Haemoglobin/);
  });

  it('accepts results from analyzer middleware with an API key (lab_results:write)', async () => {
    const key = (
      await create(api(), '/api/v1/api-clients', { name: 'LIS bridge', scopes: ['lab_results:write'] })
    ).key;
    const readOnly = (
      await create(api(), '/api/v1/api-clients', { name: 'Reader', scopes: ['patients:read'] })
    ).key;
    const message = oru('MW-1', m.specimens[1].number, ['OBX|1|NM|WBC^White cells||5.5|10*3/uL||||F']);
    const denied = await bare(t.app)
      .post('/api/ext/v1/lab/analyzers/XL200/messages')
      .set('Authorization', `Bearer ${readOnly}`)
      .send({ message });
    expect(denied.status).toBe(403);
    const res = await ok(
      await bare(t.app)
        .post('/api/ext/v1/lab/analyzers/XL200/messages')
        .set('Authorization', `Bearer ${key}`)
        .send({ message }),
      200,
      'middleware',
    );
    // Posted by middleware: a draft for the laboratory to hand over.
    expect(res).toMatchObject({ outcome: 'entered', entered: [{ status: 'draft', values: 1 }] });
    expect(
      (
        await bare(t.app)
          .post('/api/ext/v1/lab/analyzers/NOPE/messages')
          .set('Authorization', `Bearer ${key}`)
          .send({ message })
      ).status,
    ).toBe(404);
  });

  it('is verified by a person; the result then reads as final', async () => {
    const form = await ok(
      await m.pathologist.get(`/api/v1/orders/${m.labOrders[0].id}/result-form`),
      200,
      'form',
    );
    const r = (form.versions as Json[]).find((x) => x.id === m.labResultId)!;
    const verified = await ok(
      await m.pathologist.post(`/api/v1/lab/results/${r.id}/verify`).set(ifMatch(r.version)),
      200,
      'verify',
    );
    expect(verified.status).toBe('final');
  });
});

describe('AC-D1 FHIR read and export', () => {
  const fhir = (as: Agent, path: string) => as.get(`/api/fhir/r4/${path}`);

  it('exports everything of a patient as a searchset with the resources it refers to', async () => {
    const res = await fhir(m.doctor.agent, `Patient/${m.patient.id}/$everything`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/fhir+json');
    const bundle = res.body as Json;
    expect(bundle).toMatchObject({ resourceType: 'Bundle', type: 'searchset' });
    const of = (type: string) =>
      bundle.entry.filter((e: Json) => e.resource.resourceType === type).map((e: Json) => e.resource);
    const [p] = of('Patient');
    expect(p.identifier[0]).toMatchObject({ type: { coding: [{ code: 'MR' }] }, value: m.patient.uhid });
    expect(p).toMatchObject({
      gender: 'male',
      birthDate: '1974-05-02',
      meta: { profile: [expect.stringContaining('nrces.in')] },
    });
    expect(of('Encounter')[0]).toMatchObject({
      class: { code: 'AMB' },
      subject: { reference: `Patient/${m.patient.id}` },
    });
    expect(of('Condition')[0]).toMatchObject({
      code: { text: 'Viral fever' },
      verificationStatus: { coding: [{ code: 'provisional' }] },
    });
    const temp = of('Observation').find((o: Json) => o.code.coding?.[0]?.code === '8310-5');
    expect(temp).toMatchObject({
      valueQuantity: { value: 38.4, code: 'Cel' },
      category: [{ coding: [{ code: 'vital-signs' }] }],
    });
    expect(of('MedicationRequest')[0]).toMatchObject({
      intent: 'order',
      medicationCodeableConcept: { text: 'Paracetamol 500 mg tablet' },
      dispenseRequest: { expectedSupplyDuration: { value: 3, code: 'd' } },
    });
    const report = of('DiagnosticReport').find((r: Json) => r.id === m.labResultId);
    expect(report).toMatchObject({ status: 'final', category: [{ coding: [{ code: 'LAB' }] }] });
    const hb = of('Observation').find((o: Json) => o.code.coding?.[0]?.code === 'HB');
    expect(hb).toMatchObject({
      valueQuantity: { value: 10.4, unit: 'g/dL' },
      interpretation: [{ coding: [{ code: 'L' }] }],
    });
    expect(report.result.map((r: Json) => r.reference)).toContain(`Observation/${hb.id}`);
    // The second order's entered (unverified) result never leaves.
    expect(of('DiagnosticReport')).toHaveLength(1);
    const included = bundle.entry
      .filter((e: Json) => e.search.mode === 'include')
      .map((e: Json) => e.resource);
    expect(
      included.find((r: Json) => r.resourceType === 'Practitioner' && r.id === m.doctor.membershipId),
    ).toMatchObject({
      identifier: [{ type: { coding: [{ code: 'MD' }] } }],
    });
    expect(
      included.find((r: Json) => r.resourceType === 'Organization' && r.id === tenant.branchId),
    ).toBeDefined();
  });

  it('reads one resource and searches by patient', async () => {
    const cond = await ok(await fhir(m.doctor.agent, `Condition?patient=${m.patient.id}`), 200, 'search');
    expect(cond).toMatchObject({ type: 'searchset', total: 1 });
    const id = cond.entry[0].resource.id;
    expect((await ok(await fhir(m.doctor.agent, `Condition/${id}`), 200, 'read')).code.text).toBe(
      'Viral fever',
    );
    expect((await fhir(m.doctor.agent, `DiagnosticReport/${m.labResultId}`)).body.id).toBe(m.labResultId);
    expect((await fhir(m.doctor.agent, `Practitioner/${m.doctor.membershipId}`)).body.resourceType).toBe(
      'Practitioner',
    );
    expect((await fhir(m.doctor.agent, 'Basic/x')).status).toBe(404);
    expect((await fhir(m.doctor.agent, `Condition/${m.labResultId}`)).status).toBe(404);
    const cap = await ok(await fhir(m.doctor.agent, 'metadata'), 200, 'metadata');
    expect(cap).toMatchObject({ resourceType: 'CapabilityStatement', fhirVersion: '4.0.1' });
  });

  it('is scoped like the application: what the role may not read is left out', async () => {
    const all = await ok(await fhir(m.reception, `Patient/${m.patient.id}/$everything`), 200, 'reception');
    const types = new Set(all.entry.map((e: Json) => e.resource.resourceType));
    expect(types.has('Patient')).toBe(true);
    expect(types.has('Encounter')).toBe(true);
    // Reception reads released results (result:view) but no clinical notes, vitals or prescriptions.
    for (const x of ['Condition', 'MedicationRequest']) expect(types.has(x)).toBe(false);
    expect(types.has('DiagnosticReport')).toBe(true);
    const codes = all.entry
      .filter((e: Json) => e.resource.resourceType === 'Observation')
      .map((e: Json) => e.resource.code.coding[0].code);
    expect(codes).toContain('HB');
    expect(codes).not.toContain('8310-5');
    expect((await fhir(m.reception, `Condition?patient=${m.patient.id}`)).body.total).toBe(0);
    expect((await fhir(t.tenant(other.id), `Patient/${m.patient.id}`)).status).toBe(404);
    const audit = await ok(
      await api().get('/api/v1/audit-events').query({ resourceType: 'patient', resourceId: m.patient.id }),
      200,
      'audit',
    );
    expect(audit.data.map((e: Json) => e.action)).toContain('patient.fhir_read');
  });
});

describe('AC-D4 image links', () => {
  it('finds the study by accession number in the archive and links the viewer', async () => {
    const order = m.xrayOrder;
    expect((await m.radTech.post(`/api/v1/imaging/orders/${order.id}/study`)).body.code).toBe(
      'archive_not_connected',
    );
    await ok(
      await api()
        .put('/api/v1/integrations/credentials')
        .send({
          provider: 'dicomweb',
          baseUrl: `${stub.base}/dicomweb`,
          viewerUrl: 'https://viewer.example/?study={study}',
        }),
      200,
      'save archive',
    );
    expect(
      (await ok(await api().post('/api/v1/integrations/credentials/dicomweb/test'), 200, 'test')).ok,
    ).toBe(true);
    const missing = await m.radTech.post(`/api/v1/imaging/orders/${order.id}/study`);
    expect(missing.status).toBe(409);
    expect(missing.body.detail).toContain(order.number);
    stub.studies.set(order.number, '1.2.840.113619.2.55.3.604688119');
    expect((await m.reception.post(`/api/v1/imaging/orders/${order.id}/study`)).status).toBe(403);
    const linked = await ok(await m.radTech.post(`/api/v1/imaging/orders/${order.id}/study`), 200, 'link');
    expect(linked).toMatchObject({
      accessionNumber: order.number,
      studyInstanceUid: '1.2.840.113619.2.55.3.604688119',
      viewerUrl: 'https://viewer.example/?study=1.2.840.113619.2.55.3.604688119',
    });
    expect(
      (await ok(await m.doctor.agent.get(`/api/v1/imaging/orders/${order.id}/study`), 200, 'read')).linkedAt,
    ).toBeTruthy();
    expect((await m.radTech.get(`/api/v1/imaging/orders/${m.labOrders[0].id}/study`)).status).toBe(404);
  });
});

describe('AC-D2 ABDM linking and sharing (sandbox stand-in)', () => {
  const bridge = () => `/api/v1/abdm-bridge/${tenant.id}/${m.bridgeToken}`;

  it('verifies the ABHA on the patient and keeps a care context per visit with records', async () => {
    const withId = await create(api(), `/api/v1/patients/${m.patient.id}/identifiers`, {
      type: 'abha_address',
      value: m.abhaAddress,
    });
    const idf = withId.identifiers.find((i: Json) => i.type === 'abha_address');
    let view = await ok(await m.reception.get(`/api/v1/abdm/patients/${m.patient.id}`), 200, 'view');
    expect(view).toMatchObject({
      connected: false,
      abhaAddress: { value: m.abhaAddress, verification: null },
      careContexts: [],
    });
    view = await ok(
      await m.reception
        .post(`/api/v1/abdm/patients/${m.patient.id}/abha/verify-document`)
        .send({ identifierId: idf.id }),
      200,
      'verify',
    );
    expect(view.abhaAddress.verification).toBe('document');
    expect(view.careContexts).toHaveLength(1);
    expect(view.careContexts[0]).toMatchObject({ encounterId: m.visitId, linkStatus: 'pending' });
    expect(view.careContexts[0].hiTypes).toEqual([
      'OPConsultation',
      'Prescription',
      'DiagnosticReport',
      'WellnessRecord',
    ]);
    m.careContext = view.careContexts[0].reference;
    expect(
      (await m.reception.post(`/api/v1/abdm/patients/${m.patient.id}/care-contexts/link`)).body.code,
    ).toBe('abdm_not_connected');
  });

  it('links care contexts through the gateway (HIP-initiated linking)', async () => {
    const saved = await ok(
      await api().put('/api/v1/integrations/credentials').send({
        provider: 'abdm',
        clientId: 'SBX_000123',
        clientSecret: 'abdm-secret',
        hipId: 'HIP-CITY-1',
        hipName: 'City Clinic',
        hiuId: 'HIU-CITY-1',
        cmId: 'sbx',
      }),
      200,
      'save abdm',
    );
    expect(saved.secretsSaved).toEqual(['clientSecret']);
    expect(saved.callbackUrl).toMatch(new RegExp(`/api/v1/abdm-bridge/${tenant.id}/[A-Za-z0-9]+$`));
    m.bridgeToken = saved.callbackUrl.split('/').pop();
    expect((await ok(await api().post('/api/v1/integrations/credentials/abdm/test'), 200, 'test')).ok).toBe(
      true,
    );
    let view = await ok(
      await m.reception.post(`/api/v1/abdm/patients/${m.patient.id}/care-contexts/link`),
      200,
      'link',
    );
    expect(view.careContexts[0].linkStatus).toBe('requested');
    const tokenCall = lastCall('/api/hiecm/v3/token/generate-token')!;
    expect(tokenCall.headers['x-hip-id']).toBe('HIP-CITY-1');
    expect(tokenCall.body).toMatchObject({ abhaAddress: m.abhaAddress, gender: 'M', yearOfBirth: 1974 });
    expect(
      (
        await bare(t.app)
          .post(`/api/v1/abdm-bridge/${tenant.id}/wrong/api/v3/hip/token/on-generate-token`)
          .send({})
      ).status,
    ).toBe(404);
    await ok(
      await bare(t.app)
        .post(`${bridge()}/api/v3/hip/token/on-generate-token`)
        .send({ linkToken: 'link-token-1', response: { requestId: tokenCall.headers['request-id'] } }),
      202,
      'on-generate-token',
    );
    const link = lastCall('/api/hiecm/hip/v3/link/carecontext')!;
    expect(link.headers['x-link-token']).toBe('link-token-1');
    expect(link.body.patient[0]).toMatchObject({
      referenceNumber: m.patient.uhid,
      careContexts: [{ referenceNumber: m.careContext }],
    });
    view = await ok(await m.reception.get(`/api/v1/abdm/patients/${m.patient.id}`), 200, 'view');
    expect(view.careContexts[0].linkStatus).toBe('linked');
  });

  it('verifies an ABHA number with the patient’s OTP and notes profile differences', async () => {
    const otp = await ok(
      await m.reception
        .post(`/api/v1/abdm/patients/${m.patient.id}/abha/otp`)
        .send({ abhaNumber: '91-1234-5678-9012' }),
      200,
      'otp',
    );
    expect(otp.txnId).toBe('txn-1');
    expect(
      (
        await m.reception
          .post(`/api/v1/abdm/patients/${m.patient.id}/abha/otp/verify`)
          .send({ txnId: 'txn-1', otp: '000000' })
      ).status,
    ).toBe(409);
    const v = await ok(
      await m.reception
        .post(`/api/v1/abdm/patients/${m.patient.id}/abha/otp/verify`)
        .send({ txnId: 'txn-1', otp: '123456' }),
      200,
      'verify otp',
    );
    expect(v).toMatchObject({ abhaNumber: '91-1234-5678-9012', mismatches: [] });
    const view = await ok(await m.reception.get(`/api/v1/abdm/patients/${m.patient.id}`), 200, 'view');
    expect(view.abhaNumber).toMatchObject({ value: '91-1234-5678-9012', verification: 'abdm' });
    expect(view.abhaAddress.verification).toBe('abdm');
  });

  const notify = (consentId: string, status: string, extra: Json = {}) =>
    bare(t.app)
      .post(`${bridge()}/api/v3/consent/request/hip/notify`)
      .send({
        requestId: 'r-1',
        notification: {
          consentId,
          status,
          consentDetail: {
            consentId,
            patient: { id: m.abhaAddress },
            hip: { id: 'HIP-CITY-1' },
            hiTypes: ['OPConsultation', 'Prescription', 'DiagnosticReport', 'WellnessRecord'],
            careContexts: [{ patientReference: m.patient.uhid, careContextReference: m.careContext }],
            purpose: { code: 'CAREMGT' },
            permission: {
              dateRange: { from: '2020-01-01T00:00:00Z', to: '2030-01-01T00:00:00Z' },
              dataEraseAt: '2030-01-01T00:00:00Z',
            },
            ...extra,
          },
        },
      });
  const hiRequest = (
    consentId: string,
    hiu: ReturnType<typeof generateKeyMaterial>,
    transactionId: string,
    range?: Json,
  ) =>
    bare(t.app)
      .post(`${bridge()}/api/v3/hip/health-information/request`)
      .send({
        requestId: 'r-2',
        transactionId,
        hiRequest: {
          consent: { id: consentId },
          dateRange: range ?? { from: '2021-01-01T00:00:00Z', to: '2029-01-01T00:00:00Z' },
          dataPushUrl: `${stub.base}/hiu/push`,
          keyMaterial: {
            cryptoAlg: 'ECDH',
            curve: 'Curve25519',
            dhPublicKey: {
              expiry: '2030-01-01T00:00:00Z',
              parameters: 'Curve25519/32byte random key',
              keyValue: hiu.publicKey,
            },
            nonce: hiu.nonce,
          },
        },
      });

  it('shares encrypted FHIR documents under a granted consent and logs it (IO-01)', async () => {
    await ok(await notify('consent-1', 'GRANTED'), 202, 'notify');
    expect(lastCall('/api/hiecm/consent/v3/request/hip/on-notify')!.body.acknowledgement).toEqual({
      status: 'ok',
      consentId: 'consent-1',
    });
    const hiu = generateKeyMaterial();
    const res = await ok(await hiRequest('consent-1', hiu, 'txn-share-1'), 202, 'hi request');
    expect(res).toMatchObject({ accepted: true, entries: 4 });
    const push = stub.pushes.at(-1)!;
    expect(push).toMatchObject({
      transactionId: 'txn-share-1',
      pageCount: 1,
      keyMaterial: { curve: 'Curve25519' },
    });
    const docs = push.entries.map((e: Json) =>
      JSON.parse(
        decrypt(e.content, hiu, {
          publicKey: push.keyMaterial.dhPublicKey.keyValue,
          nonce: push.keyMaterial.nonce,
        }),
      ),
    );
    const titles = docs.map(
      (d: Json) => d.entry[0].resource.type.text ?? d.entry[0].resource.type.coding[0].display,
    );
    expect(titles.sort()).toEqual(
      [
        'Clinical consultation report',
        'Diagnostic studies report',
        'Prescription record',
        'Wellness Record',
      ].sort(),
    );
    for (const d of docs) {
      expect(d).toMatchObject({ resourceType: 'Bundle', type: 'document' });
      expect(d.entry[0].resource.resourceType).toBe('Composition');
    }
    const op = docs.find((d: Json) => d.entry[0].resource.type.coding?.[0]?.code === '371530004');
    const sections = op.entry[0].resource.section.map((s: Json) => s.title);
    expect(sections).toEqual(expect.arrayContaining(['Diagnoses', 'Vital signs', 'Medications']));
    expect(
      lastCall('/api/hiecm/data-flow/v3/health-information/notify')!.body.notification.statusNotification
        .sessionStatus,
    ).toBe('TRANSFERRED');
    const log = await ok(await m.records.get('/api/v1/abdm/transfers'), 200, 'log');
    expect(log.data[0]).toMatchObject({
      direction: 'sent',
      outcome: 'delivered',
      entryCount: 4,
      careContexts: [m.careContext],
    });
  });

  it('refuses shares without a valid consent for the dates asked, and logs each refusal', async () => {
    const hiu = generateKeyMaterial();
    const pushes = stub.pushes.length;
    expect((await ok(await hiRequest('nope', hiu, 'txn-x1'), 202, 'unknown')).reason).toContain(
      'No consent artefact',
    );
    expect(
      (
        await ok(
          await hiRequest('consent-1', hiu, 'txn-x2', {
            from: '2019-01-01T00:00:00Z',
            to: '2025-01-01T00:00:00Z',
          }),
          202,
          'range',
        )
      ).reason,
    ).toContain('outside');
    await ok(await notify('consent-1', 'REVOKED'), 202, 'revoke');
    expect((await ok(await hiRequest('consent-1', hiu, 'txn-x3'), 202, 'revoked')).reason).toContain(
      'revoked',
    );
    expect(stub.pushes.length).toBe(pushes);
    const log = await ok(await m.records.get('/api/v1/abdm/transfers'), 200, 'log');
    expect(log.data.slice(0, 3).map((x: Json) => x.outcome)).toEqual(['refused', 'refused', 'refused']);
    const consents = await ok(await m.records.get('/api/v1/abdm/consents'), 200, 'consents');
    expect(consents.data.find((c: Json) => c.consentId === 'consent-1')).toMatchObject({
      role: 'hip',
      status: 'revoked',
      patient: { id: m.patient.id },
    });
  });

  it('requests records from other providers (HIU) and keeps them read-only until consent ends', async () => {
    const req = await create(m.doctor.agent, `/api/v1/abdm/patients/${m.patient.id}/consent-requests`, {
      hiTypes: ['Prescription'],
      dateFrom: '2024-01-01',
      dateTo: '2026-12-01',
      expiresAt: '2030-01-01',
    });
    expect(req).toMatchObject({ status: 'requested', purpose: 'CAREMGT', abhaAddress: m.abhaAddress });
    const init = lastCall('/api/hiecm/consent/v3/request/init')!;
    expect(init.headers['x-hiu-id']).toBe('HIU-CITY-1');
    expect(init.body.consent).toMatchObject({
      patient: { id: m.abhaAddress },
      hiu: { id: 'HIU-CITY-1' },
      hiTypes: ['Prescription'],
    });
    await ok(
      await bare(t.app)
        .post(`${bridge()}/api/v3/hiu/consent/request/on-init`)
        .send({ consentRequest: { id: 'creq-1' }, response: { requestId: init.headers['request-id'] } }),
      202,
      'on-init',
    );
    await ok(
      await bare(t.app)
        .post(`${bridge()}/api/v3/hiu/consent/request/notify`)
        .send({
          requestId: 'n1',
          notification: {
            consentRequestId: 'creq-1',
            status: 'GRANTED',
            consentArtefacts: [{ id: 'art-1' }],
          },
        }),
      202,
      'hiu notify',
    );
    expect(lastCall('/api/hiecm/consent/v3/fetch')!.body).toEqual({ consentId: 'art-1' });
    await ok(
      await bare(t.app)
        .post(`${bridge()}/api/v3/hiu/consent/on-fetch`)
        .send({
          consent: {
            status: 'GRANTED',
            consentDetail: {
              consentId: 'art-1',
              hip: { id: 'OTHER-HIP' },
              hiTypes: ['Prescription'],
              careContexts: [{ patientReference: 'P-9', careContextReference: 'V-9' }],
              permission: {
                dateRange: { from: '2024-01-01T00:00:00Z', to: '2026-12-01T23:59:59Z' },
                dataEraseAt: '2030-01-01T23:59:59Z',
              },
            },
          },
        }),
      202,
      'on-fetch',
    );
    const hiReq = lastCall('/api/hiecm/data-flow/v3/health-information/request')!;
    expect(hiReq.body.hiRequest).toMatchObject({
      consent: { id: 'art-1' },
      dataPushUrl: expect.stringMatching(/\/data-push$/),
    });
    await ok(
      await bare(t.app)
        .post(`${bridge()}/api/v3/hiu/health-information/on-request`)
        .send({
          hiRequest: { transactionId: 'txn-in-1', sessionStatus: 'REQUESTED' },
          response: { requestId: hiReq.headers['request-id'] },
        }),
      202,
      'on-request',
    );
    // The other provider encrypts its document to our key.
    const hip = generateKeyMaterial();
    const ours = hiReq.body.hiRequest.keyMaterial;
    const doc = {
      resourceType: 'Bundle',
      type: 'document',
      id: 'ext-1',
      entry: [{ resource: { resourceType: 'Composition', title: 'Prescription' } }],
    };
    const pushed = await ok(
      await bare(t.app)
        .post(`${bridge()}/data-push`)
        .send({
          pageNumber: 1,
          pageCount: 1,
          transactionId: 'txn-in-1',
          entries: [
            {
              content: encrypt(JSON.stringify(doc), hip, {
                publicKey: ours.dhPublicKey.keyValue,
                nonce: ours.nonce,
              }),
              media: 'application/fhir+json',
              checksum: 'x',
              careContextReference: 'V-9',
            },
          ],
          keyMaterial: {
            cryptoAlg: 'ECDH',
            curve: 'Curve25519',
            dhPublicKey: { keyValue: hip.publicKey },
            nonce: hip.nonce,
          },
        }),
      202,
      'push',
    );
    expect(pushed.stored).toBe(1);
    const list = await ok(
      await m.doctor.agent.get(`/api/v1/abdm/patients/${m.patient.id}/consent-requests`),
      200,
      'requests',
    );
    const consent = list.data[0].consents[0];
    expect(list.data[0].status).toBe('granted');
    expect(consent).toMatchObject({ consentId: 'art-1', hipId: 'OTHER-HIP', records: 1 });
    const records = await ok(
      await m.doctor.agent.get(`/api/v1/abdm/consents/${consent.id}/records`),
      200,
      'records',
    );
    expect(records.data[0]).toMatchObject({ careContextReference: 'V-9', bundle: { id: 'ext-1' } });
    expect((await m.reception.get(`/api/v1/abdm/consents/${consent.id}/records`)).status).toBe(403);
    // Revoked: the received data is erased.
    await ok(
      await bare(t.app)
        .post(`${bridge()}/api/v3/hiu/consent/request/notify`)
        .send({
          requestId: 'n2',
          notification: {
            consentRequestId: 'creq-1',
            status: 'REVOKED',
            consentArtefacts: [{ id: 'art-1' }],
          },
        }),
      202,
      'revoke',
    );
    expect(
      (await ok(await m.doctor.agent.get(`/api/v1/abdm/consents/${consent.id}/records`), 200, 'after')).data,
    ).toEqual([]);
  });
});

describe('AC-D5 claim bundles and the exchange', () => {
  it('builds the pre-authorization bundle and submits it to the payer through NHCX', async () => {
    const payer = await create(api(), '/api/v1/payers', {
      code: `NH${word()}`.slice(0, 20),
      name: 'Exchange Insurance',
      kind: 'insurer',
      nhcxCode: 'payer-1@hcx',
    });
    expect(payer.nhcxCode).toBe('payer-1@hcx');
    const p = await create(api(), '/api/v1/patients', {
      branchId: tenant.branchId,
      name: `${word()} ${word()}`,
      sex: 'female',
      ageYears: 45,
    });
    const withCov = await create(api(), `/api/v1/patients/${p.id}/coverages`, {
      payerId: payer.id,
      policyNumber: `POL${word()}`,
      memberId: `M${word()}`,
    });
    const coverage = withCov.coverages.at(-1);
    const visit = await create(api(), '/api/v1/visits/direct', {
      branchId: tenant.branchId,
      patientId: p.id,
    });
    let pa = await create(m.insurance, '/api/v1/preauthorizations', {
      encounterId: visit.id,
      coverageId: coverage.id,
      requestedMinor: 1500000,
      diagnosis: 'Fracture of the forearm',
      treatment: 'Open reduction and internal fixation',
      expectedDays: 2,
    });
    const bundle = await ok(await m.insurance.get(`/api/v1/preauthorizations/${pa.id}/fhir`), 200, 'bundle');
    expect(bundle).toMatchObject({ resourceType: 'Bundle', type: 'collection' });
    const claimRes = bundle.entry.find((e: Json) => e.resource.resourceType === 'Claim').resource;
    expect(claimRes).toMatchObject({
      use: 'preauthorization',
      status: 'draft',
      total: { value: 15000, currency: 'INR' },
      insurer: { reference: `Organization/${payer.id}` },
      diagnosis: [{ diagnosisCodeableConcept: { text: 'Fracture of the forearm' } }],
    });
    expect(claimRes.supportingInfo.map((s: Json) => s.category.text)).toEqual([
      'Proposed treatment',
      'Expected length of stay',
    ]);
    const types = bundle.entry.map((e: Json) => e.resource.resourceType).sort();
    expect(types).toEqual(['Claim', 'Coverage', 'Encounter', 'Organization', 'Organization', 'Patient']);

    const early = await m.insurance.post(`/api/v1/preauthorizations/${pa.id}/nhcx`);
    expect(early.status).toBe(409);
    expect(early.body.detail).toContain('on the desk first');
    pa = await ok(
      await m.insurance.post(`/api/v1/preauthorizations/${pa.id}/submit`).set(ifMatch(pa.version)).send({}),
      200,
      'desk submit',
    );
    expect((await m.insurance.post(`/api/v1/preauthorizations/${pa.id}/nhcx`)).body.code).toBe(
      'nhcx_not_connected',
    );
    await ok(
      await api()
        .put('/api/v1/integrations/credentials')
        .send({
          provider: 'nhcx',
          participantCode: 'hospital-1@hcx',
          username: 'hospital-user',
          password: 'hcx-pass',
          privateKey: pem(hospitalKeys.privateKey),
        }),
      200,
      'save nhcx',
    );
    const sub = await create(m.insurance, `/api/v1/preauthorizations/${pa.id}/nhcx`);
    expect(sub).toMatchObject({
      use: 'preauthorization',
      status: 'submitted',
      recipientCode: 'payer-1@hcx',
      response: null,
    });
    const sent = stub.nhcx.find((x) => x.path === '/nhcx/preauth/submit')!;
    const opened = jweDecrypt(sent.body.payload, pem(payerKeys.privateKey));
    expect(opened.header).toMatchObject({
      alg: 'RSA-OAEP-256',
      enc: 'A256GCM',
      'x-hcx-sender_code': 'hospital-1@hcx',
      'x-hcx-recipient_code': 'payer-1@hcx',
      'x-hcx-correlation_id': sub.correlationId,
    });
    expect((opened.payload as Json).entry[0].resource).toMatchObject({
      resourceType: 'Claim',
      use: 'preauthorization',
      status: 'active',
    });

    // The payer answers through the exchange, encrypted to the hospital.
    const saved = (await api().get('/api/v1/integrations/credentials')).body.data.find(
      (c: Json) => c.provider === 'nhcx',
    );
    const answer = jweEncrypt(
      {
        resourceType: 'Bundle',
        type: 'collection',
        entry: [
          {
            resource: {
              resourceType: 'ClaimResponse',
              outcome: 'complete',
              disposition: 'Approved',
              preAuthRef: 'PA-778',
              total: [
                { category: { coding: [{ code: 'benefit' }] }, amount: { value: 12000, currency: 'INR' } },
              ],
            },
          },
        ],
      },
      hospitalKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      { 'x-hcx-correlation_id': sub.correlationId },
    );
    const bridgeUrl = new URL(saved.callbackUrl).pathname;
    expect(
      (await bare(t.app).post(`${bridgeUrl}/preauth/on_submit`).send({ payload: 'not.a.jwe.x' })).status,
    ).toBe(400);
    await ok(
      await bare(t.app).post(`${bridgeUrl}/preauth/on_submit`).send({ payload: answer }),
      202,
      'on_submit',
    );
    const list = await ok(
      await m.insurance.get(`/api/v1/preauthorizations/${pa.id}/nhcx`),
      200,
      'submissions',
    );
    expect(list.data[0]).toMatchObject({
      status: 'responded',
      response: {
        outcome: 'complete',
        disposition: 'Approved',
        approvedMinor: 1200000,
        preAuthRef: 'PA-778',
      },
    });
    expect((await m.reception.get(`/api/v1/preauthorizations/${pa.id}/fhir`)).status).toBe(403);
  });
});

describe('AC-D6 permissions, isolation, entitlement', () => {
  it('keeps every part to its permission, its organization and its plan', async () => {
    expect(
      (
        await m.reception.post(`/api/v1/abdm/patients/${m.patient.id}/consent-requests`).send({
          hiTypes: ['Prescription'],
          dateFrom: '2024-01-01',
          dateTo: '2024-02-01',
          expiresAt: '2030-01-01',
        })
      ).status,
    ).toBe(403);
    expect((await m.reception.get('/api/v1/abdm/transfers')).status).toBe(403);
    expect(
      (
        await m.tech
          .post(`/api/v1/abdm/patients/${m.patient.id}/abha/otp`)
          .send({ abhaNumber: '91-1234-5678-9012' })
      ).status,
    ).toBe(403);
    const o = t.tenant(other.id);
    expect((await o.get(`/api/v1/abdm/patients/${m.patient.id}`)).status).toBe(404);
    expect((await o.get(`/api/v1/lab/analyzers/${m.analyzer.id}/messages`)).status).toBe(404);
    expect((await o.get(`/api/v1/imaging/orders/${m.xrayOrder.id}/study`)).status).toBe(404);
    expect(
      (
        await bare(t.app)
          .post(`/api/v1/abdm-bridge/${other.id}/${m.bridgeToken}/api/v3/consent/request/hip/notify`)
          .send({})
      ).status,
    ).toBe(404);
    await override(tenant.id, 'feature.module.abdm', { enabled: false });
    const off = await m.reception.get(`/api/v1/abdm/patients/${m.patient.id}`);
    expect(off.status).toBe(403);
    expect(off.body.type).toContain('entitlement-required');
    await revoke(tenant.id, 'feature.module.abdm');
    await override(tenant.id, 'feature.module.laboratory', { enabled: false });
    expect((await m.tech.get('/api/v1/lab/analyzers')).status).toBe(403);
    await revoke(tenant.id, 'feature.module.laboratory');
    expect((await m.tech.get('/api/v1/lab/analyzers')).status).toBe(200);
  });
});
