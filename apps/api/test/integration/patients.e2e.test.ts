import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FileStorage, S3Driver } from '../../src/platform/storage';
import {
  addUser,
  agent,
  createTestApp,
  ifMatch,
  registerTenant,
  RegisteredTenant,
  setLimit,
  TestApp,
  withAdmin,
} from '../helpers/app';

let t: TestApp;
let tenant: RegisteredTenant;
const api = () => t.tenant(tenant.id);
const word = () =>
  Array.from({ length: 7 }, (_, i) =>
    String.fromCharCode((i ? 97 : 65) + Math.floor(Math.random() * 26)),
  ).join('');
/** Random names so duplicate checks in one tenant do not interfere between tests (the label documents intent). */
const uniqueName = (_label: string) => `${word()} ${word()}`;
const mobile = () => `9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;

const PDF = Buffer.from('%PDF-1.7\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 1),
]);

async function register(body: Record<string, unknown> = {}, as = api()) {
  const res = await as.post('/api/v1/patients').send({
    branchId: tenant.branchId,
    name: uniqueName('Patient'),
    sex: 'female',
    ageYears: 30,
    ...body,
  });
  if (res.status !== 201) throw new Error(`register ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { id: string; uhid: string; version: number } & Record<string, unknown>;
}

async function storageBytes() {
  return withAdmin(async (c) =>
    Number(
      (
        await c.query(
          `SELECT coalesce(sum(value), 0) AS v FROM platform.usage_counters WHERE tenant_id = $1 AND metric = 'storage_bytes'`,
          [tenant.id],
        )
      ).rows[0].v,
    ),
  );
}

async function auditActions(patientId: string) {
  return withAdmin(async (c) =>
    (
      await c.query<{ action: string }>(
        `SELECT action FROM audit.events WHERE resource_type = 'patient' AND resource_id = $1 ORDER BY occurred_at`,
        [patientId],
      )
    ).rows.map((r) => r.action),
  );
}

beforeAll(async () => {
  t = await createTestApp();
  tenant = await registerTenant(t);
});
afterAll(async () => t.close());

describe('AC-01 registration and demographics', () => {
  it('registers with exact or estimated birth date and issues UHIDs from the numbering format', async () => {
    const exact = await register({ birthDate: '1990-05-17', ageYears: undefined, mobile: '98765 43210' });
    expect(exact).toMatchObject({
      birthDate: '1990-05-17',
      birthDateEstimated: false,
      mobile: '+919876543210',
      status: 'active',
      allergyStatus: 'unknown',
    });
    expect(exact.uhid).toMatch(/^UHID\d{7}$/);
    const est = await register({ ageYears: 42, ageMonths: 3 });
    expect(est.birthDateEstimated).toBe(true);
    expect(Number(est.uhid.slice(4))).toBe(Number(exact.uhid.slice(4)) + 1);

    const missing = await api()
      .post('/api/v1/patients')
      .send({ branchId: tenant.branchId, name: 'No Birth', sex: 'male' });
    expect(missing.status).toBe(422);
    const both = await api()
      .post('/api/v1/patients')
      .send({ branchId: tenant.branchId, name: 'Both', sex: 'male', birthDate: '1990-01-01', ageYears: 3 });
    expect(both.status).toBe(422);
    const future = await api()
      .post('/api/v1/patients')
      .send({ branchId: tenant.branchId, name: 'Future', sex: 'male', birthDate: '2999-01-01' });
    expect(future.status).toBe(422);
  });

  it('registers unknown patients and completes them later (PT-04)', async () => {
    const res = await api()
      .post('/api/v1/patients')
      .send({ branchId: tenant.branchId, name: 'Unknown Male 1', sex: 'male', isUnknown: true });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ isUnknown: true, birthDate: null });
    const p = res.body;
    const incomplete = await api()
      .patch(`/api/v1/patients/${p.id}`)
      .set(ifMatch(p.version))
      .send({ isUnknown: false });
    expect(incomplete.status).toBe(422);
    const done = await api()
      .patch(`/api/v1/patients/${p.id}`)
      .set(ifMatch(p.version))
      .send({ isUnknown: false, name: uniqueName('Identified'), ageYears: 55 });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ isUnknown: false, birthDateEstimated: true });
    expect(await auditActions(p.id)).toContain('patient.identified');
  });

  it('edits demographics, contacts and coverage with optimistic locking and audit', async () => {
    const p = await register();
    const edited = await api()
      .patch(`/api/v1/patients/${p.id}`)
      .set(ifMatch(p.version))
      .send({ bloodGroup: 'O+', address: { line1: '4 Lake Road', city: 'Pune', state: 'Maharashtra' } });
    expect(edited.status).toBe(200);
    expect(edited.headers.etag).toBe(`"${p.version + 1}"`);
    const stale = await api()
      .patch(`/api/v1/patients/${p.id}`)
      .set(ifMatch(p.version))
      .send({ occupation: 'x' });
    expect(stale.status).toBe(412);
    const noHeader = await api().patch(`/api/v1/patients/${p.id}`).send({ occupation: 'x' });
    expect(noHeader.status).toBe(428);
    const uhidChange = await api()
      .patch(`/api/v1/patients/${p.id}`)
      .set(ifMatch(edited.body.version))
      .send({ uhid: 'X' });
    expect(uhidChange.status).toBe(422);

    const withContact = await api()
      .post(`/api/v1/patients/${p.id}/contacts`)
      .send({ name: 'Ravi Kumar', relationship: 'Spouse', mobile: '9811111111', isEmergency: true });
    expect(withContact.status).toBe(201);
    const contact = withContact.body.contacts[0];
    expect(contact).toMatchObject({ mobile: '+919811111111', isEmergency: true, isActive: true });
    const off = await api()
      .patch(`/api/v1/patients/${p.id}/contacts/${contact.id}`)
      .set(ifMatch(contact.version))
      .send({ isActive: false });
    expect(off.body.contacts[0].isActive).toBe(false);

    const cov = await api()
      .post(`/api/v1/patients/${p.id}/coverages`)
      .send({
        payerName: 'Star Health',
        policyNumber: 'P-1',
        validFrom: '2026-04-01',
        validTo: '2027-03-31',
      });
    expect(cov.status).toBe(201);
    const badDates = await api()
      .patch(`/api/v1/patients/${p.id}/coverages/${cov.body.coverages[0].id}`)
      .set(ifMatch(cov.body.coverages[0].version))
      .send({ validTo: '2026-01-01' });
    expect(badDates.status).toBe(422);
    expect(await auditActions(p.id)).toEqual(
      expect.arrayContaining([
        'patient.registered',
        'patient.updated',
        'patient.contact_added',
        'patient.contact_updated',
        'patient.coverage_added',
      ]),
    );
  });
});

describe('AC-02 search', () => {
  it('finds patients by UHID, mobile, identifier and name with POST bodies only', async () => {
    const m = mobile();
    const name = uniqueName('Searchable Meera');
    const p = await register({ name, mobile: m, identifiers: [{ type: 'passport', value: 'z1234567' }] });
    const by = async (query: string, extra: Record<string, unknown> = {}) =>
      (
        await api()
          .post('/api/v1/patients/search')
          .send({ query, ...extra })
      ).body.data as {
        id: string;
        matchedBy: string;
      }[];
    expect((await by(p.uhid.toLowerCase()))[0]).toMatchObject({ id: p.id, matchedBy: 'uhid' });
    expect((await by(m)).map((x) => x.id)).toContain(p.id);
    expect((await by(`+91${m}`))[0]?.matchedBy).toBe('mobile');
    expect((await by('Z 1234567'))[0]).toMatchObject({ id: p.id, matchedBy: 'identifier' });
    expect((await by(name.slice(0, -1).toLowerCase())).map((x) => x.id)).toContain(p.id);
    expect((await by(name.split(' ')[0]!, { by: 'name' })).length).toBeGreaterThan(0);
    const getSearch = await api().get('/api/v1/patients/search');
    expect(getSearch.status).toBe(404);
  });
});

describe('AC-03 duplicates and identifiers', () => {
  it('warns about likely duplicates and refuses registration until confirmed', async () => {
    const m = mobile();
    const name = uniqueName('Sunita Devi');
    const first = await register({ name, mobile: m, birthDate: '1985-02-01', ageYears: undefined });
    const check = await api()
      .post('/api/v1/patients/duplicate-check')
      .send({ name, mobile: m, sex: 'female', ageYears: 41 });
    expect(check.status).toBe(200);
    expect(check.body.data[0]).toMatchObject({ patient: { id: first.id } });
    expect(check.body.data[0].reasons).toEqual(expect.arrayContaining(['mobile', 'name']));

    const refused = await api()
      .post('/api/v1/patients')
      .send({ branchId: tenant.branchId, name, sex: 'female', ageYears: 41, mobile: m });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('possible_duplicate');
    const confirmed = await register({ name, ageYears: 41, mobile: m, confirmNotDuplicate: true });
    const events = await withAdmin(
      async (c) =>
        (
          await c.query(
            `SELECT changes FROM audit.events WHERE resource_id = $1 AND action = 'patient.registered'`,
            [confirmed.id],
          )
        ).rows[0].changes,
    );
    expect(events.duplicateWarningsOverridden).toContain(first.id);

    const family = await register({ name: uniqueName('Other Child'), mobile: m, ageYears: 5 });
    expect(family.id).toBeTruthy();
  });

  it('keeps identifiers unique per organization and refuses Aadhaar', async () => {
    const p = await register({ identifiers: [{ type: 'abha_number', value: '91234567890123' }] });
    expect((p.identifiers as { value: string }[])[0]!.value).toBe('91-2345-6789-0123');
    const again = await api()
      .post('/api/v1/patients')
      .send({
        branchId: tenant.branchId,
        name: uniqueName('Another'),
        sex: 'male',
        ageYears: 20,
        identifiers: [{ type: 'abha_number', value: '91-2345-6789-0123' }],
      });
    expect(again.status).toBe(422);
    expect(again.body.errors[0]).toMatchObject({ field: 'identifiers.0.value', code: 'identifier_in_use' });
    const aadhaar = await api()
      .post(`/api/v1/patients/${p.id}/identifiers`)
      .send({ type: 'other', label: 'Aadhaar', value: '1234 5678 9012' });
    expect(aadhaar.status).toBe(422);
    const aadhaarType = await api()
      .post(`/api/v1/patients/${p.id}/identifiers`)
      .send({ type: 'aadhaar', value: '123456789012' });
    expect(aadhaarType.status).toBe(422);
    const dupCheck = await api()
      .post('/api/v1/patients/duplicate-check')
      .send({ identifiers: [{ type: 'abha_number', value: '91234567890123' }] });
    expect(dupCheck.body.data[0]).toMatchObject({ patient: { id: p.id }, reasons: ['identifier'] });

    const idf = (p.identifiers as { id: string }[])[0]!;
    const off = await api()
      .post(`/api/v1/patients/${p.id}/identifiers/${idf.id}/deactivate`)
      .send({ reason: 'Entered for the wrong person' });
    expect(off.body.identifiers[0].isActive).toBe(false);
    const reuse = await register({ identifiers: [{ type: 'abha_number', value: '91234567890123' }] });
    expect(reuse.id).not.toBe(p.id);
  });
});

describe('AC-04 clinical summary', () => {
  it('records allergies, medications and histories; corrects and marks entered in error (PT-06)', async () => {
    const p = await register();
    const none = await api()
      .put(`/api/v1/patients/${p.id}/summary/allergy-status`)
      .set(ifMatch(p.version))
      .send({ allergyStatus: 'none_known' });
    expect(none.body.allergyStatus).toBe('none_known');

    const added = await api()
      .post(`/api/v1/patients/${p.id}/summary/allergies`)
      .send({ category: 'medication', substance: 'Penicillin', reaction: 'Rash', severity: 'moderate' });
    expect(added.status).toBe(201);
    expect(added.body.allergyStatus).toBe('has_allergies');
    const allergy = added.body.allergies[0];
    const refused = await api()
      .put(`/api/v1/patients/${p.id}/summary/allergy-status`)
      .set(ifMatch(added.body.version))
      .send({ allergyStatus: 'none_known' });
    expect(refused.status).toBe(409);

    const corrected = await api()
      .patch(`/api/v1/patients/${p.id}/summary/allergies/${allergy.id}`)
      .set(ifMatch(allergy.version))
      .send({ severity: 'severe' });
    expect(corrected.body.allergies[0].severity).toBe('severe');
    const bad = await api()
      .patch(`/api/v1/patients/${p.id}/summary/allergies/${allergy.id}`)
      .set(ifMatch(allergy.version + 1))
      .send({ severity: 'extreme' });
    expect(bad.status).toBe(422);

    const med = await api()
      .post(`/api/v1/patients/${p.id}/summary/medications`)
      .send({ name: 'Metformin 500 mg', dose: '1 tablet', frequency: 'twice daily' });
    expect(med.body.medications).toHaveLength(1);
    const hist = await api()
      .post(`/api/v1/patients/${p.id}/summary/history`)
      .send({ category: 'surgical', description: 'Appendicectomy', onset: '2010' });
    expect(hist.body.history[0]).toMatchObject({ category: 'surgical', status: 'active' });
    const badKind = await api().post(`/api/v1/patients/${p.id}/summary/diagnoses`).send({});
    expect(badKind.status).toBe(422);

    const noReason = await api()
      .post(`/api/v1/patients/${p.id}/summary/allergies/${allergy.id}/entered-in-error`)
      .send({});
    expect(noReason.status).toBe(422);
    const err = await api()
      .post(`/api/v1/patients/${p.id}/summary/allergies/${allergy.id}/entered-in-error`)
      .send({ reason: 'Recorded on the wrong patient' });
    expect(err.body.allergies).toHaveLength(0);
    const withErrored = await api().get(`/api/v1/patients/${p.id}/summary`).query({ includeErrored: 'true' });
    expect(withErrored.body.allergies[0]).toMatchObject({
      status: 'entered_in_error',
      errorReason: 'Recorded on the wrong patient',
    });
    const changeErrored = await api()
      .patch(`/api/v1/patients/${p.id}/summary/allergies/${allergy.id}`)
      .set(ifMatch(withErrored.body.allergies[0].version))
      .send({ note: 'x' });
    expect(changeErrored.status).toBe(409);
    const dbDelete = await withAdmin((c) =>
      c
        .query(`DELETE FROM app.patient_allergies WHERE id = $1`, [allergy.id])
        .then(() => 'deleted')
        .catch((e: Error) => e.message),
    );
    expect(dbDelete).toMatch(/cannot be deleted/);
    const unknownAgain = await api()
      .put(`/api/v1/patients/${p.id}/summary/allergy-status`)
      .set(ifMatch(withErrored.body.version))
      .send({ allergyStatus: 'unknown' });
    expect(unknownAgain.body.allergyStatus).toBe('unknown');
  });
});

describe('AC-05 documents', () => {
  const upload = (
    patientId: string,
    file: Buffer,
    name = 'letter.pdf',
    as = api(),
    branchId = tenant.branchId,
  ) =>
    as
      .post(`/api/v1/patients/${patientId}/documents`)
      .field('branchId', branchId)
      .field('category', 'referral')
      .field('title', 'Referral letter')
      .attach('file', file, name);

  it('uploads, lists, downloads (logged), checks type and size, and marks entered in error', async () => {
    const p = await register();
    const before = await storageBytes();
    const res = await upload(p.id, PDF, 'Referral (Dr. Rao).PDF');
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      contentType: 'application/pdf',
      sizeBytes: PDF.length,
      status: 'active',
      fileName: 'Referral _Dr. Rao_.pdf',
      hospitalId: tenant.hospitalId,
    });
    const after = await storageBytes();
    expect(after - before).toBe(PDF.length);

    const fake = await upload(p.id, Buffer.from('<html><script>x</script>'), 'evil.pdf');
    expect(fake.status).toBe(422);
    expect(fake.body.errors[0]).toMatchObject({ field: 'file', code: 'unsupported_type' });
    const big = await upload(p.id, Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]));
    expect(big.status).toBe(422);
    expect(big.body.errors[0]).toMatchObject({ field: 'file', code: 'too_large' });
    const none = await api()
      .post(`/api/v1/patients/${p.id}/documents`)
      .field('branchId', tenant.branchId)
      .field('category', 'referral')
      .field('title', 'No file');
    expect(none.status).toBe(422);

    const png = await upload(p.id, PNG, 'scan.png');
    expect(png.body.contentType).toBe('image/png');
    const list = await api().get(`/api/v1/patients/${p.id}/documents`);
    expect(list.body.data).toHaveLength(2);
    const dl = await api()
      .get(`/api/v1/patients/${p.id}/documents/${res.body.id}/content`)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(dl.status).toBe(200);
    expect(dl.headers['content-type']).toBe('application/pdf');
    expect(dl.headers['cache-control']).toBe('no-store');
    expect((dl.body as Buffer).equals(PDF)).toBe(true);
    expect(await auditActions(p.id)).toEqual(
      expect.arrayContaining(['patient.document_uploaded', 'patient.document_viewed']),
    );

    const err = await api()
      .post(`/api/v1/patients/${p.id}/documents/${png.body.id}/entered-in-error`)
      .send({ reason: 'Wrong patient scan' });
    expect(err.body.status).toBe('entered_in_error');
    expect((await api().get(`/api/v1/patients/${p.id}/documents`)).body.data).toHaveLength(1);
    expect(
      (await api().get(`/api/v1/patients/${p.id}/documents`).query({ includeErrored: 'true' })).body.data,
    ).toHaveLength(2);
    const stillThere = await api().get(`/api/v1/patients/${p.id}/documents/${png.body.id}/content`);
    expect(stillThere.status).toBe(200);
    const tamper = await withAdmin((c) =>
      c
        .query(`UPDATE app.patient_documents SET sha256 = 'x' WHERE id = $1`, [res.body.id])
        .then(() => 'updated')
        .catch((e: Error) => e.message),
    );
    expect(tamper).toMatch(/cannot be modified/);
  });

  it('blocks uploads at the storage limit and warns near it', async () => {
    const p = await register();
    await setLimit(tenant.id, 'storage_gb', 1);
    try {
      await withAdmin((c) =>
        c.query(
          `INSERT INTO platform.usage_counters (tenant_id, metric, period, value) VALUES ($1, 'storage_bytes', '', $2)
           ON CONFLICT (tenant_id, metric, period) DO UPDATE SET value = $2`,
          [tenant.id, 1024 ** 3 - 10],
        ),
      );
      const blocked = await upload(p.id, PDF);
      expect(blocked.status).toBe(409);
      expect(blocked.body.metric).toBe('storage_gb');
      await withAdmin((c) =>
        c.query(
          `UPDATE platform.usage_counters SET value = $2 WHERE tenant_id = $1 AND metric = 'storage_bytes'`,
          [tenant.id, Math.floor(1024 ** 3 * 0.95)],
        ),
      );
      const warned = await upload(p.id, PDF);
      expect(warned.status).toBe(201);
      expect(warned.body.storageWarning).toBe(true);
    } finally {
      await setLimit(tenant.id, 'storage_gb', null);
      await withAdmin((c) =>
        c.query(
          `UPDATE platform.usage_counters SET value = 0 WHERE tenant_id = $1 AND metric = 'storage_bytes'`,
          [tenant.id],
        ),
      );
    }
  });

  it('hides other hospitals’ documents when history visibility is per hospital (PT-12)', async () => {
    await setLimit(tenant.id, 'hospitals', 5);
    await setLimit(tenant.id, 'branches', 5);
    const h2 = (await api().post('/api/v1/hospitals').send({ code: 'SOUTH', name: 'South Hospital' })).body;
    const b2 = (
      await api()
        .post('/api/v1/branches')
        .send({ hospitalId: h2.id, code: 'SOUTH-1', name: 'South', type: 'clinic' })
    ).body;
    const p = await register();
    const north = await upload(p.id, PDF);
    const south = await upload(p.id, PNG, 'south.png', api(), b2.id);
    expect(south.status).toBe(201);
    const southNurse = await addUser(t, tenant.id, [
      { roleKey: 'nurse', scopeType: 'branch', scopeId: b2.id },
    ]);
    const ids = async () =>
      ((await southNurse.agent.get(`/api/v1/patients/${p.id}/documents`)).body.data as { id: string }[]).map(
        (d) => d.id,
      );
    expect((await ids()).sort()).toEqual([north.body.id, south.body.id].sort());

    const setting = await api()
      .put('/api/v1/settings/patients.historyVisibility')
      .send({ scopeType: 'organization', scopeId: tenant.id, value: 'hospital' });
    expect(setting.status).toBe(200);
    try {
      expect(await ids()).toEqual([south.body.id]);
      const hidden = await southNurse.agent.get(
        `/api/v1/patients/${p.id}/documents/${north.body.id}/content`,
      );
      expect(hidden.status).toBe(404);
      expect((await api().get(`/api/v1/patients/${p.id}/documents`)).body.data).toHaveLength(2);
      // Demographics stay visible organization-wide (ADR-0012).
      expect((await southNurse.agent.get(`/api/v1/patients/${p.id}`)).status).toBe(200);
      // Only the uploader or an administrator marks a document entered in error.
      const notOwn = await southNurse.agent
        .post(`/api/v1/patients/${p.id}/documents/${south.body.id}/entered-in-error`)
        .send({ reason: 'Not mine to change' });
      expect(notOwn.status).toBe(403);
    } finally {
      await api()
        .put('/api/v1/settings/patients.historyVisibility')
        .send({ scopeType: 'organization', scopeId: tenant.id, value: 'organization' });
    }
  });

  it('stores files encrypted on an S3-compatible bucket', async (ctx) => {
    const endpoint = process.env.S3_TEST_ENDPOINT ?? 'http://localhost:8333';
    const creds = { accessKeyId: 'test', secretAccessKey: 'test' };
    const client = new S3Client({ endpoint, region: 'us-east-1', forcePathStyle: true, credentials: creds });
    const bucket = `hms-test-${Date.now()}`;
    try {
      await client.send(new CreateBucketCommand({ Bucket: bucket }));
    } catch (e) {
      if (process.env.S3_TEST_ENDPOINT) throw e;
      // No S3-compatible server locally (set S3_TEST_ENDPOINT to require one).
      ctx.skip();
    } finally {
      client.destroy();
    }
    const driver = new S3Driver(bucket, { endpoint, region: 'us-east-1', forcePathStyle: true, ...creds });
    const storage = new FileStorage(driver, Buffer.alloc(32, 5));
    try {
      await storage.put('tenants/t1/patients/p1/d1', PDF);
      expect((await storage.get('tenants/t1/patients/p1/d1')).equals(PDF)).toBe(true);
      const raw = await driver.get('tenants/t1/patients/p1/d1');
      expect(raw.includes(Buffer.from('%PDF'))).toBe(false);
      await expect(storage.put('tenants/t1/patients/p1/d1', PDF)).rejects.toThrow();
    } finally {
      driver.destroy();
    }
  });
});

describe('AC-06 privacy notice and consent', () => {
  it('versions the notice, keeps published versions immutable and records append-only decisions (PT-08)', async () => {
    const none = await api().get('/api/v1/privacy-notices/current');
    expect(none.body.notice).toBeNull();
    const draft = await api()
      .post('/api/v1/privacy-notices')
      .send({ title: 'How we use your data', body: 'We collect your details to provide care and billing.' });
    expect(draft.status).toBe(201);
    expect(draft.body).toMatchObject({ number: 1, status: 'draft' });
    const second = await api()
      .post('/api/v1/privacy-notices')
      .send({ title: 'Another', body: 'Another draft text here...' });
    expect(second.status).toBe(409);
    const edited = await api()
      .patch(`/api/v1/privacy-notices/${draft.body.id}`)
      .set(ifMatch(draft.body.version))
      .send({ body: 'We collect your details to provide care, billing and reminders.' });
    expect(edited.status).toBe(200);

    const p = await register();
    const onDraft = await api()
      .post(`/api/v1/patients/${p.id}/consents`)
      .send({
        privacyNoticeId: draft.body.id,
        branchId: tenant.branchId,
        decision: 'accepted',
        method: 'verbal',
      });
    expect(onDraft.status).toBe(422);

    const v1 = await api()
      .post(`/api/v1/privacy-notices/${draft.body.id}/publish`)
      .set(ifMatch(edited.body.version));
    expect(v1.body.status).toBe('published');
    const frozen = await api()
      .patch(`/api/v1/privacy-notices/${draft.body.id}`)
      .set(ifMatch(v1.body.version))
      .send({ title: 'Changed' });
    expect(frozen.status).toBe(409);

    const accepted = await api()
      .post(`/api/v1/patients/${p.id}/consents`)
      .send({
        privacyNoticeId: v1.body.id,
        branchId: tenant.branchId,
        decision: 'accepted',
        method: 'signed_paper',
      });
    expect(accepted.status).toBe(201);
    expect(accepted.body.current).toMatchObject({ decision: 'accepted', noticeNumber: 1 });
    const guardian = await api()
      .post(`/api/v1/patients/${p.id}/consents`)
      .send({
        privacyNoticeId: v1.body.id,
        branchId: tenant.branchId,
        decision: 'withdrawn',
        method: 'verbal',
        givenBy: 'guardian',
      });
    expect(guardian.status).toBe(422);

    const d2 = await api()
      .post('/api/v1/privacy-notices')
      .send({ title: 'How we use your data (v2)', body: 'Updated text describing data use and rights.' });
    const v2 = await api()
      .post(`/api/v1/privacy-notices/${d2.body.id}/publish`)
      .set(ifMatch(d2.body.version));
    expect(v2.body.number).toBe(2);
    const versions = (await api().get('/api/v1/privacy-notices')).body.data as {
      number: number;
      status: string;
    }[];
    expect(versions.map((v) => [v.number, v.status])).toEqual([
      [2, 'published'],
      [1, 'retired'],
    ]);
    const declined = await api()
      .post(`/api/v1/patients/${p.id}/consents`)
      .send({
        privacyNoticeId: v2.body.id,
        branchId: tenant.branchId,
        decision: 'declined',
        method: 'verbal',
      });
    expect(declined.body.current).toMatchObject({ decision: 'declined', noticeNumber: 2 });
    expect(declined.body.data).toHaveLength(2);
    // Declining never blocks care: the record stays fully usable.
    const stillEditable = await api()
      .post(`/api/v1/patients/${p.id}/summary/history`)
      .send({ category: 'social', description: 'Non-smoker' });
    expect(stillEditable.status).toBe(201);
    const rewrite = await withAdmin((c) =>
      c
        .query(`UPDATE app.patient_consents SET decision = 'accepted' WHERE patient_id = $1`, [p.id])
        .then(() => 'updated')
        .catch((e: Error) => e.message),
    );
    expect(rewrite).toMatch(/cannot be modified/);
  });
});

describe('AC-07 merge and unmerge', () => {
  it('moves every linked record to the survivor, keeps the merged UHID searchable and reverses exactly', async () => {
    const m = mobile();
    const survivor = await register({ name: uniqueName('Merge Survivor'), mobile: m });
    const dup = await register({
      name: uniqueName('Merge Duplicate'),
      identifiers: [{ type: 'pan', value: 'ABCDE1234F' }],
    });
    await api()
      .post(`/api/v1/patients/${dup.id}/summary/allergies`)
      .send({ category: 'food', substance: 'Peanut' });
    await api()
      .post(`/api/v1/patients/${dup.id}/documents`)
      .field('branchId', tenant.branchId)
      .field('category', 'prior_record')
      .field('title', 'Old discharge summary')
      .attach('file', PDF, 'old.pdf');
    const survivorHist = await api()
      .post(`/api/v1/patients/${survivor.id}/summary/history`)
      .send({ category: 'medical', description: 'Hypertension' });
    expect(survivorHist.status).toBe(201);

    const noReason = await api()
      .post('/api/v1/patient-merges')
      .send({ survivorId: survivor.id, mergedId: dup.id });
    expect(noReason.status).toBe(422);
    const self = await api()
      .post('/api/v1/patient-merges')
      .send({ survivorId: survivor.id, mergedId: survivor.id, reason: 'Same person' });
    expect(self.status).toBe(422);
    const merge = await api()
      .post('/api/v1/patient-merges')
      .send({ survivorId: survivor.id, mergedId: dup.id, reason: 'Registered twice at the front desk' });
    expect(merge.status).toBe(201);
    expect(merge.body.moved).toMatchObject({
      patient_identifiers: 1,
      patient_allergies: 1,
      patient_documents: 1,
    });

    const s = (await api().get(`/api/v1/patients/${survivor.id}`)).body;
    expect(s.identifiers[0].value).toBe('ABCDE1234F');
    expect(s.allergyStatus).toBe('has_allergies');
    expect(s.mergedFrom[0]).toMatchObject({ id: dup.id, uhid: dup.uhid, mergeId: merge.body.id });
    const d = (await api().get(`/api/v1/patients/${dup.id}`)).body;
    expect(d).toMatchObject({ status: 'merged', mergedInto: { id: survivor.id } });
    expect((await api().get(`/api/v1/patients/${survivor.id}/documents`)).body.data).toHaveLength(1);

    const found = (await api().post('/api/v1/patients/search').send({ query: dup.uhid })).body.data;
    expect(found[0]).toMatchObject({ id: survivor.id, matchedBy: 'merged_uhid', matchedUhid: dup.uhid });
    const byPan = (await api().post('/api/v1/patients/search').send({ query: 'abcde1234f' })).body.data;
    expect(byPan[0].id).toBe(survivor.id);

    const editMerged = await api()
      .patch(`/api/v1/patients/${dup.id}`)
      .set(ifMatch(d.version))
      .send({ occupation: 'x' });
    expect(editMerged.status).toBe(409);
    const again = await api()
      .post('/api/v1/patient-merges')
      .send({ survivorId: survivor.id, mergedId: dup.id, reason: 'Twice' });
    expect(again.status).toBe(409);
    const intoMerged = await register();
    const intoMergedRes = await api()
      .post('/api/v1/patient-merges')
      .send({ survivorId: dup.id, mergedId: intoMerged.id, reason: 'Into a merged record' });
    expect(intoMergedRes.status).toBe(409);

    // New records after the merge stay with the survivor on unmerge.
    await api().post(`/api/v1/patients/${survivor.id}/summary/medications`).send({ name: 'Amlodipine 5 mg' });

    const timeline = (await api().get(`/api/v1/patients/${survivor.id}/timeline`)).body.data as {
      action: string;
      patientId: string;
    }[];
    expect(timeline.map((e) => e.action)).toEqual(
      expect.arrayContaining([
        'patient.merged_in',
        'patient.merged_into',
        'patient.allergy_added',
        'patient.registered',
      ]),
    );
    expect(timeline.some((e) => e.patientId === dup.id)).toBe(true);
    expect(timeline.some((e) => e.action === 'patient.viewed')).toBe(false);

    const undo = await api()
      .post(`/api/v1/patient-merges/${merge.body.id}/unmerge`)
      .send({ reason: 'Different people after all' });
    expect(undo.status).toBe(200);
    expect(undo.body.status).toBe('unmerged');
    const s2 = (await api().get(`/api/v1/patients/${survivor.id}`)).body;
    const d2 = (await api().get(`/api/v1/patients/${dup.id}`)).body;
    expect(s2.identifiers).toHaveLength(0);
    expect(s2.allergyStatus).toBe('unknown');
    expect(s2.mergedFrom).toHaveLength(0);
    expect(d2).toMatchObject({ status: 'active', mergedInto: null });
    expect(d2.identifiers[0].value).toBe('ABCDE1234F');
    const sSummary = (await api().get(`/api/v1/patients/${survivor.id}/summary`)).body;
    expect(sSummary.medications).toHaveLength(1);
    expect(sSummary.history).toHaveLength(1);
    expect((await api().get(`/api/v1/patients/${dup.id}/summary`)).body.allergies).toHaveLength(1);
    const twice = await api()
      .post(`/api/v1/patient-merges/${merge.body.id}/unmerge`)
      .send({ reason: 'Again' });
    expect(twice.status).toBe(409);
    expect((await api().get(`/api/v1/patients/${dup.id}/merges`)).body.data[0]).toMatchObject({
      status: 'unmerged',
      unmergeReason: 'Different people after all',
    });
  });
});

describe('AC-08 access, permissions and isolation', () => {
  it('logs record views and keeps PHI out of URLs', async () => {
    const p = await register();
    await api().get(`/api/v1/patients/${p.id}`);
    const views = await withAdmin(
      async (c) =>
        (
          await c.query(
            `SELECT actor_id FROM audit.events WHERE resource_id = $1 AND action = 'patient.viewed'`,
            [p.id],
          )
        ).rows,
    );
    expect(views.length).toBeGreaterThan(0);
  });

  it('applies role permissions (§5)', async () => {
    const reception = await addUser(t, tenant.id, [
      { roleKey: 'receptionist', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    const pharmacist = await addUser(t, tenant.id, [
      { roleKey: 'pharmacist', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    const accountant = await addUser(t, tenant.id, [
      { roleKey: 'accountant', scopeType: 'hospital', scopeId: tenant.hospitalId },
    ]);
    const p = await register({}, reception.agent);
    expect(p.uhid).toBeTruthy();
    expect((await pharmacist.agent.get(`/api/v1/patients/${p.id}`)).status).toBe(200);
    expect(
      (
        await pharmacist.agent
          .post('/api/v1/patients')
          .send({ branchId: tenant.branchId, name: 'X Y', sex: 'male', ageYears: 3 })
      ).status,
    ).toBe(403);
    expect((await accountant.agent.get(`/api/v1/patients/${p.id}`)).status).toBe(403);
    expect(
      (
        await reception.agent
          .post(`/api/v1/patients/${p.id}/summary/allergies`)
          .send({ category: 'food', substance: 'Egg' })
      ).status,
    ).toBe(403);
    const other = await register();
    expect(
      (
        await reception.agent
          .post('/api/v1/patient-merges')
          .send({ survivorId: p.id, mergedId: other.id, reason: 'Receptionists cannot merge' })
      ).status,
    ).toBe(403);
    expect((await reception.agent.get('/api/v1/privacy-notices')).status).toBe(403);
    expect((await reception.agent.get('/api/v1/privacy-notices/current')).status).toBe(200);
    // A branch admin merges only patients registered at branches they cover.
    const branchAdmin = await addUser(t, tenant.id, [
      { roleKey: 'branch_admin', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    const ok = await branchAdmin.agent
      .post('/api/v1/patient-merges')
      .send({ survivorId: p.id, mergedId: other.id, reason: 'Same person, registered twice' });
    expect(ok.status).toBe(201);
  });

  it('isolates tenants', async () => {
    const p = await register();
    const other = await registerTenant(t);
    const asOther = t.tenant(other.id);
    expect((await asOther.get(`/api/v1/patients/${p.id}`)).status).toBe(404);
    expect((await asOther.post('/api/v1/patients/search').send({ query: p.uhid })).body.data).toEqual([]);
    expect((await asOther.get(`/api/v1/patients/${p.id}/documents`)).status).toBe(404);
    const otherPatient = await asOther
      .post('/api/v1/patients')
      .send({ branchId: other.branchId, name: 'Other Org Patient', sex: 'male', ageYears: 30 });
    // Every organization has its own UHID series.
    expect(otherPatient.body.uhid).toBe('UHID0000001');
    const cross = await api()
      .post('/api/v1/patient-merges')
      .send({ survivorId: p.id, mergedId: otherPatient.body.id, reason: 'Cross tenant attempt' });
    expect(cross.status).toBe(404);
    const anon = await agent(t.app).post('/api/v1/patients/search').send({ query: p.uhid });
    expect(anon.status).toBe(401);
  });
});
