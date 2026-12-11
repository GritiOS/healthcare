import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DatabaseService } from '../../src/platform/database';
import { DocumentNumberService } from '../../src/platform/numbering';
import {
  addUser,
  createTestApp,
  ifMatch,
  registerTenant,
  RegisteredTenant,
  TestApp,
  withAdmin,
} from '../helpers/app';

let t: TestApp;
let tenant: RegisteredTenant;
const api = () => t.tenant(tenant.id);
const unique = () => Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 1e4);

async function create(resource: string, body: Record<string, unknown>) {
  const res = await api().post(`/api/v1/masters/${resource}`).send(body);
  if (res.status !== 201) throw new Error(`${resource} ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { id: string; version: number } & Record<string, unknown>;
}

async function department(code: string, branchId = tenant.branchId) {
  const res = await api()
    .post('/api/v1/departments')
    .send({ branchId, code, name: `Dept ${code}` });
  if (res.status !== 201) throw new Error(`department ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { id: string };
}

beforeAll(async () => {
  t = await createTestApp();
  tenant = await registerTenant(t);
});
afterAll(async () => t.close());

describe('AC-01 organization masters', () => {
  it('creates, searches, edits, deactivates and reactivates; codes are unique and immutable', async () => {
    const s = await create('specialties', { code: 'card', name: 'Cardiology' });
    expect(s).toMatchObject({ code: 'CARD', name: 'Cardiology', isActive: true });

    const dup = await api().post('/api/v1/masters/specialties').send({ code: 'Card', name: 'Other' });
    expect(dup.status).toBe(409);

    const search = await api().get('/api/v1/masters/specialties').query({ search: 'cardio' });
    expect(search.body.data.map((x: { id: string }) => x.id)).toContain(s.id);

    const codeChange = await api()
      .patch(`/api/v1/masters/specialties/${s.id}`)
      .set(ifMatch(s.version))
      .send({ code: 'X' });
    expect(codeChange.status).toBe(422);

    const renamed = await api()
      .patch(`/api/v1/masters/specialties/${s.id}`)
      .set(ifMatch(s.version))
      .send({ name: 'Cardiology & Vascular' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.version).toBe(s.version + 1);

    const stale = await api()
      .patch(`/api/v1/masters/specialties/${s.id}`)
      .set(ifMatch(s.version))
      .send({ name: 'Stale' });
    expect(stale.status).toBe(412);

    const noReason = await api()
      .post(`/api/v1/masters/specialties/${s.id}/deactivate`)
      .set(ifMatch(renamed.body.version))
      .send({});
    expect(noReason.status).toBe(422);
    const off = await api()
      .post(`/api/v1/masters/specialties/${s.id}/deactivate`)
      .set(ifMatch(renamed.body.version))
      .send({ reason: 'Merged into another specialty' });
    expect(off.body.isActive).toBe(false);
    const inactive = await api().get('/api/v1/masters/specialties').query({ isActive: 'false' });
    expect(inactive.body.data.map((x: { id: string }) => x.id)).toContain(s.id);

    // Inactive masters cannot be chosen for new records (MD-04).
    const dept = await api().post('/api/v1/departments').send({
      branchId: tenant.branchId,
      code: 'CARDX',
      name: 'Cardiology OPD',
      specialtyId: s.id,
    });
    expect(dept.status).toBe(422);

    const on = await api()
      .post(`/api/v1/masters/specialties/${s.id}/activate`)
      .set(ifMatch(off.body.version));
    expect(on.body.isActive).toBe(true);
  });

  it('validates references between masters and keeps services searchable', async () => {
    const cat = await create('service-categories', { code: 'LAB', name: 'Laboratory' });
    const tax = await create('tax-codes', { code: 'GST0', name: 'Exempt', rateBp: 0, sacHsn: '999311' });
    const svc = await create('services', {
      code: 'CBC',
      name: 'Complete blood count',
      kind: 'lab',
      categoryId: cat.id,
      taxCodeId: tax.id,
      sampleType: 'Whole blood',
    });
    expect(svc).toMatchObject({ code: 'CBC', kind: 'lab', categoryId: cat.id, unit: 'each' });
    const bad = await api()
      .post('/api/v1/masters/services')
      .send({ code: 'X1', name: 'Xray', kind: 'lab', categoryId: '0190f0a0-0000-7000-8000-000000000000' });
    expect(bad.status).toBe(422);
    expect(bad.body.errors[0].field).toBe('categoryId');

    const vt = await create('visit-types', {
      code: 'NEW',
      name: 'New visit',
      category: 'new',
      defaultMinutes: 15,
      serviceId: svc.id,
    });
    expect(vt.serviceId).toBe(svc.id);
    const med = await create('medicines', {
      genericName: 'Paracetamol',
      dosageForm: 'tablet',
      strength: '500 mg',
      route: 'oral',
    });
    expect(med).toMatchObject({ schedule: 'none', reference: null });
    const term = await create('diagnosis-terms', { display: 'Fever, unspecified' });
    expect(term.reference).toBeNull();

    const search = await api().get('/api/v1/masters/services').query({ search: 'blood' });
    expect(search.body.data).toHaveLength(1);
  });

  it('restricts master edits to organization-wide roles', async () => {
    const branchAdmin = await addUser(t, tenant.id, [
      { roleKey: 'branch_admin', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    expect((await branchAdmin.agent.get('/api/v1/masters/specialties')).status).toBe(200);
    expect(
      (await branchAdmin.agent.post('/api/v1/masters/specialties').send({ code: 'NEURO', name: 'Neurology' }))
        .status,
    ).toBe(403);
  });
});

describe('AC-02 tariffs', () => {
  it('resolves branch → hospital → organization, patient category first, and never edits past prices', async () => {
    const cat = await create('service-categories', { code: `C${unique()}`, name: 'Consultations' });
    const svc = await create('services', {
      code: `S${unique()}`,
      name: 'OPD consultation',
      kind: 'consultation',
      categoryId: cat.id,
    });
    const senior = await create('patient-categories', { code: `P${unique()}`, name: 'Senior citizen' });
    const resolve = async (patientCategoryId?: string) =>
      (
        await api()
          .get('/api/v1/tariffs/resolve')
          .query({
            serviceId: svc.id,
            branchId: tenant.branchId,
            ...(patientCategoryId ? { patientCategoryId } : {}),
          })
      ).body.tariff as { amountMinor: number; scopeType: string } | null;

    expect(await resolve()).toBeNull();
    const org = await api()
      .post('/api/v1/tariffs')
      .send({ serviceId: svc.id, scopeType: 'organization', amountMinor: 50000 });
    expect(org.status).toBe(201);
    expect(await resolve()).toMatchObject({ amountMinor: 50000, scopeType: 'organization' });

    await api()
      .post('/api/v1/tariffs')
      .send({ serviceId: svc.id, scopeType: 'hospital', scopeId: tenant.hospitalId, amountMinor: 60000 });
    expect(await resolve()).toMatchObject({ amountMinor: 60000, scopeType: 'hospital' });
    await api()
      .post('/api/v1/tariffs')
      .send({ serviceId: svc.id, scopeType: 'branch', scopeId: tenant.branchId, amountMinor: 70000 });
    expect(await resolve()).toMatchObject({ amountMinor: 70000, scopeType: 'branch' });

    // A category row at the organization does not beat a general row at the branch (scope first).
    await api().post('/api/v1/tariffs').send({
      serviceId: svc.id,
      scopeType: 'organization',
      patientCategoryId: senior.id,
      amountMinor: 30000,
    });
    expect(await resolve(senior.id)).toMatchObject({ amountMinor: 70000 });
    await api().post('/api/v1/tariffs').send({
      serviceId: svc.id,
      scopeType: 'branch',
      scopeId: tenant.branchId,
      patientCategoryId: senior.id,
      amountMinor: 35000,
    });
    expect(await resolve(senior.id)).toMatchObject({ amountMinor: 35000 });
    expect(await resolve()).toMatchObject({ amountMinor: 70000 });

    // Price change: the old row is closed, not edited (MD-03).
    const later = new Date(Date.now() + 86_400_000).toISOString();
    const raise = await api()
      .post('/api/v1/tariffs')
      .send({ serviceId: svc.id, scopeType: 'organization', amountMinor: 55000, effectiveFrom: later });
    expect(raise.status).toBe(201);
    const all = (await api().get('/api/v1/tariffs').query({ serviceId: svc.id, scopeType: 'organization' }))
      .body.data as {
      amountMinor: number;
      effectiveTo: string | null;
      patientCategoryId: string | null;
    }[];
    const general = all.filter((r) => !r.patientCategoryId);
    expect(general.map((r) => r.amountMinor)).toEqual([50000, 55000]);
    expect(general[0]!.effectiveTo).toBe(later);
    expect(general[1]!.effectiveTo).toBeNull();
    const atLater = await api()
      .get('/api/v1/tariffs/resolve')
      .query({
        serviceId: svc.id,
        branchId: tenant.branchId,
        at: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      });
    expect(atLater.body.tariff.amountMinor).toBe(70000); // the branch override still wins

    const past = await api().post('/api/v1/tariffs').send({
      serviceId: svc.id,
      scopeType: 'organization',
      amountMinor: 1,
      effectiveFrom: '2020-01-01T00:00:00.000Z',
    });
    expect(past.status).toBe(422);
    const same = await api()
      .post('/api/v1/tariffs')
      .send({ serviceId: svc.id, scopeType: 'organization', amountMinor: 2, effectiveFrom: later });
    expect(same.status).toBe(409);
  });
});

describe('AC-03 terminology', () => {
  it('imports into a draft, publishes, keeps published versions immutable, and tenants can search and reference', async () => {
    await withAdmin((c) =>
      c.query(`DELETE FROM platform.codes WHERE version_id IN (SELECT id FROM platform.code_system_versions WHERE status = 'draft');
               DELETE FROM platform.code_system_versions WHERE status = 'draft'`),
    );
    const label = `test-${unique()}`;
    const v = await t
      .platform()
      .post('/api/v1/platform/code-systems/icd10/versions')
      .send({ label, sourceNote: 'Integration test codes' });
    expect(v.status).toBe(201);
    const second = await t
      .platform()
      .post('/api/v1/platform/code-systems/icd10/versions')
      .send({ label: `${label}b`, sourceNote: 'x x x' });
    expect(second.status).toBe(409);

    const empty = await t
      .platform()
      .post(`/api/v1/platform/code-systems/versions/${v.body.id}/publish`)
      .set(ifMatch(v.body.version));
    expect(empty.status).toBe(409);
    const imported = await t
      .platform()
      .post(`/api/v1/platform/code-systems/versions/${v.body.id}/codes`)
      .send({
        codes: [
          { code: 'T00.1', display: 'Test condition one' },
          { code: 'T00.2', display: 'Test condition two' },
        ],
      });
    expect(imported.body.codeCount).toBe(2);
    const pub = await t
      .platform()
      .post(`/api/v1/platform/code-systems/versions/${v.body.id}/publish`)
      .set(ifMatch(imported.body.version));
    expect(pub.body.status).toBe('published');

    const after = await t
      .platform()
      .post(`/api/v1/platform/code-systems/versions/${v.body.id}/codes`)
      .send({ codes: [{ code: 'T00.3', display: 'x' }] });
    expect(after.status).toBe(409);
    await expect(
      withAdmin((c) =>
        c.query(`UPDATE platform.codes SET display = 'changed' WHERE version_id = $1`, [v.body.id]),
      ),
    ).rejects.toThrow();

    const search = await api().get('/api/v1/terminology/icd10/search').query({ q: 'T00' });
    expect(search.body.version.id).toBe(v.body.id);
    expect(search.body.data.map((c: { code: string }) => c.code)).toEqual(['T00.1', 'T00.2']);
    expect((await api().get('/api/v1/terminology/snomed/search').query({ q: 'x' })).status).toBe(404);

    const term = await create('diagnosis-terms', {
      display: `Test diagnosis ${unique()}`,
      reference: { versionId: v.body.id, code: 'T00.2' },
    });
    expect(term.reference).toMatchObject({
      system: 'icd10',
      versionLabel: label,
      code: 'T00.2',
      display: 'Test condition two',
    });
    const missing = await api()
      .post('/api/v1/masters/diagnosis-terms')
      .send({ display: `Other ${unique()}`, reference: { versionId: v.body.id, code: 'NOPE' } });
    expect(missing.status).toBe(422);
  });
});

describe('AC-04 clinical templates', () => {
  it('validates definitions, publishes immutable versions and starts new drafts from the published one', async () => {
    const tpl = await api()
      .post('/api/v1/clinical-templates')
      .send({ code: `T${unique()}`, name: 'General examination', kind: 'examination' });
    expect(tpl.status).toBe(201);
    const draft = tpl.body.versions[0];
    expect(draft).toMatchObject({ number: 1, status: 'draft', definition: { sections: [] } });

    const empty = await api()
      .post(`/api/v1/template-versions/${draft.id}/publish`)
      .set(ifMatch(draft.version));
    expect(empty.status).toBe(409);

    const badDef = await api()
      .put(`/api/v1/template-versions/${draft.id}`)
      .set(ifMatch(draft.version))
      .send({
        definition: {
          sections: [
            {
              id: 'vitals',
              title: 'Vitals',
              fields: [{ id: 'side', label: 'Side', type: 'select', options: ['Left'] }],
            },
          ],
        },
      });
    expect(badDef.status).toBe(422);

    const definition = {
      sections: [
        {
          id: 'vitals',
          title: 'Vitals',
          fields: [
            { id: 'pulse', label: 'Pulse', type: 'number', unit: '/min', min: 0, max: 300 },
            { id: 'notes', label: 'Notes', type: 'textarea' },
            { id: 'side', label: 'Side', type: 'select', options: ['Left', 'Right'] },
          ],
        },
      ],
    };
    const saved = await api()
      .put(`/api/v1/template-versions/${draft.id}`)
      .set(ifMatch(draft.version))
      .send({ definition });
    expect(saved.status).toBe(200);
    const v1 = saved.body.versions[0];
    const pub = await api().post(`/api/v1/template-versions/${v1.id}/publish`).set(ifMatch(v1.version));
    expect(pub.body.versions[0]).toMatchObject({ status: 'published', number: 1 });

    const edit = await api()
      .put(`/api/v1/template-versions/${v1.id}`)
      .set(ifMatch(pub.body.versions[0].version))
      .send({ definition });
    expect(edit.status).toBe(409);
    await expect(
      withAdmin((c) =>
        c.query(`UPDATE app.clinical_template_versions SET definition = '{"sections":[]}' WHERE id = $1`, [
          v1.id,
        ]),
      ),
    ).rejects.toThrow();

    const v2 = await api().post(`/api/v1/clinical-templates/${tpl.body.id}/drafts`);
    expect(v2.status).toBe(201);
    expect(v2.body.versions[0]).toMatchObject({ number: 2, status: 'draft', definition });
    expect((await api().post(`/api/v1/clinical-templates/${tpl.body.id}/drafts`)).status).toBe(409);
    const pub2 = await api()
      .post(`/api/v1/template-versions/${v2.body.versions[0].id}/publish`)
      .set(ifMatch(v2.body.versions[0].version));
    expect(pub2.body.versions.map((v: { status: string }) => v.status)).toEqual(['published', 'retired']);
  });

  it('lets a department head manage only their department templates', async () => {
    const dept = await department(`D${unique()}`.slice(0, 10));
    const head = await addUser(t, tenant.id, [
      { roleKey: 'department_head', scopeType: 'department', scopeId: dept.id },
    ]);
    const own = await head.agent
      .post('/api/v1/clinical-templates')
      .send({ code: `H${unique()}`, name: 'Dept note', kind: 'other', departmentId: dept.id });
    expect(own.status).toBe(201);
    const orgWide = await head.agent
      .post('/api/v1/clinical-templates')
      .send({ code: `O${unique()}`, name: 'Org note', kind: 'other' });
    expect(orgWide.status).toBe(403);
  });
});

describe('AC-05 hours, holidays and doctor availability', () => {
  it('enforces MD-09 against branch hours and other rows of the same doctor', async () => {
    const hours = await api()
      .put(`/api/v1/branches/${tenant.branchId}/hours`)
      .send({
        sessions: [
          { weekday: 1, opensAt: '09:00', closesAt: '13:00' },
          { weekday: 1, opensAt: '16:00', closesAt: '20:00' },
          { weekday: 2, opensAt: '09:00', closesAt: '17:00' },
        ],
      });
    expect(hours.status).toBe(200);
    const overlap = await api()
      .put(`/api/v1/branches/${tenant.branchId}/hours`)
      .send({
        sessions: [
          { weekday: 1, opensAt: '09:00', closesAt: '13:00' },
          { weekday: 1, opensAt: '12:00', closesAt: '14:00' },
        ],
      });
    expect(overlap.status).toBe(422);

    const hol = await api()
      .post(`/api/v1/branches/${tenant.branchId}/holidays`)
      .send({ date: '2027-01-26', name: 'Republic Day' });
    expect(hol.status).toBe(201);
    expect(
      (
        await api()
          .post(`/api/v1/branches/${tenant.branchId}/holidays`)
          .send({ date: '2027-01-26', name: 'Again' })
      ).status,
    ).toBe(409);
    expect(
      (await api().get(`/api/v1/branches/${tenant.branchId}/holidays`).query({ year: 2027 })).body.data,
    ).toHaveLength(1);
    expect((await api().delete(`/api/v1/branches/holidays/${hol.body.id}`)).status).toBe(204);

    const doctor = await addUser(
      t,
      tenant.id,
      [{ roleKey: 'doctor', scopeType: 'branch', scopeId: tenant.branchId }],
      { isPrescriber: true },
    );
    const nurse = await addUser(t, tenant.id, [
      { roleKey: 'nurse', scopeType: 'branch', scopeId: tenant.branchId },
    ]);
    const spec = await create('specialties', { code: `S${unique()}`, name: 'General medicine' });
    const dept = await department(`G${unique()}`.slice(0, 10));

    const profile = await api()
      .put(`/api/v1/doctors/${doctor.membershipId}/profile`)
      .send({
        registrationCouncil: 'State Medical Council',
        registrationNumber: `R${unique()}`,
        primarySpecialtyId: spec.id,
        departmentIds: [dept.id],
      });
    expect(profile.status).toBe(200);
    expect(profile.body.profile).toMatchObject({
      specialtyIds: [spec.id],
      departmentIds: [dept.id],
      consultationMinutes: 15,
      version: 1,
    });
    expect((await api().put(`/api/v1/doctors/${nurse.membershipId}/profile`).send({})).status).toBe(409);
    const list = await api().get('/api/v1/doctors').query({ specialtyId: spec.id });
    expect(list.body.data.map((d: { membershipId: string }) => d.membershipId)).toEqual([
      doctor.membershipId,
    ]);
    const stale = await api().put(`/api/v1/doctors/${doctor.membershipId}/profile`).set(ifMatch(0)).send({});
    expect(stale.status).toBe(412);

    const row = { branchId: tenant.branchId, slotMinutes: 15, validFrom: '2027-01-01' };
    const outside = await api()
      .put(`/api/v1/doctors/${doctor.membershipId}/availability`)
      .send({ rows: [{ ...row, weekday: 1, startsAt: '12:00', endsAt: '14:00' }] });
    expect(outside.status).toBe(422);
    expect(outside.body.errors[0]).toMatchObject({ field: 'rows.0.startsAt' });
    const overlapping = await api()
      .put(`/api/v1/doctors/${doctor.membershipId}/availability`)
      .send({
        rows: [
          { ...row, weekday: 2, startsAt: '09:00', endsAt: '12:00' },
          { ...row, weekday: 2, startsAt: '11:00', endsAt: '13:00' },
        ],
      });
    expect(overlapping.status).toBe(422);
    const ok = await api()
      .put(`/api/v1/doctors/${doctor.membershipId}/availability`)
      .send({
        rows: [
          { ...row, weekday: 1, startsAt: '09:00', endsAt: '13:00' },
          { ...row, weekday: 2, startsAt: '10:00', endsAt: '12:00' },
        ],
      });
    expect(ok.status).toBe(200);
    expect(ok.body.rows).toHaveLength(2);

    // Hours cannot shrink under existing availability.
    const shrink = await api()
      .put(`/api/v1/branches/${tenant.branchId}/hours`)
      .send({
        sessions: [
          { weekday: 1, opensAt: '10:00', closesAt: '13:00' },
          { weekday: 2, opensAt: '09:00', closesAt: '17:00' },
        ],
      });
    expect(shrink.status).toBe(409);
  });
});

describe('AC-06 numbering', () => {
  it('uses the branch → hospital → organization format and issues gap-free numbers per series', async () => {
    const put = await api()
      .put('/api/v1/settings/numbering.bill')
      .send({
        scopeType: 'hospital',
        scopeId: tenant.hospitalId,
        value: { template: 'INV/{FY}/{SEQ:4}', reset: 'financial_year', series: 'hospital' },
      });
    expect(put.status).toBe(200);
    const bad = await api()
      .put('/api/v1/settings/numbering.bill')
      .send({
        scopeType: 'organization',
        value: { template: 'INV/{SEQ}', reset: 'monthly', series: 'hospital' },
      });
    expect(bad.status).toBe(422);

    const preview = await api()
      .get('/api/v1/numbering/preview')
      .query({ documentType: 'bill', branchId: tenant.branchId });
    expect(preview.status).toBe(200);
    expect(preview.body.next).toMatch(/^INV\/\d{4}-\d{2}\/0001$/);

    const db = t.app.get(DatabaseService);
    const numbers = t.app.get(DocumentNumberService);
    const issued = await db.tenantTransaction(tenant.id, async (tx) => [
      (await numbers.issue(tx, tenant.id, 'bill', tenant.branchId)).number,
      (await numbers.issue(tx, tenant.id, 'bill', tenant.branchId)).number,
    ]);
    expect(issued[0]).toBe(preview.body.next);
    expect(issued[1]).toMatch(/0002$/);
    // A rolled-back transaction does not consume a number.
    await expect(
      db.tenantTransaction(tenant.id, async (tx) => {
        await numbers.issue(tx, tenant.id, 'bill', tenant.branchId);
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    const next = await api()
      .get('/api/v1/numbering/preview')
      .query({ documentType: 'bill', branchId: tenant.branchId });
    expect(next.body.next).toMatch(/0003$/);
  });
});

describe('AC-07 imports', () => {
  it('saves all rows or none and reports row errors', async () => {
    const cat = await create('service-categories', { code: `I${unique()}`, name: 'Imaging' });
    const code = (n: number) => `IM${unique()}${n}`.slice(0, 20);
    const rows = [
      { code: code(1), name: 'X-ray chest', kind: 'radiology', categoryCode: cat.code, modality: 'X-ray' },
      { code: code(2), name: 'Ultrasound abdomen', kind: 'radiology', categoryCode: 'NOPE' },
    ];
    const failed = await api().post('/api/v1/imports/services').send({ rows });
    expect(failed.status).toBe(422);
    expect(failed.body.errors).toEqual([expect.objectContaining({ field: 'rows.1.categoryCode' })]);
    const none = await api().get('/api/v1/masters/services').query({ search: 'X-ray chest' });
    expect(none.body.data).toHaveLength(0);

    rows[1]!.categoryCode = cat.code as string;
    const ok = await api().post('/api/v1/imports/services').send({ rows });
    expect(ok.body).toEqual({ created: 2 });
    const again = await api()
      .post('/api/v1/imports/services')
      .send({ rows: [rows[0]] });
    expect(again.status).toBe(422);
    expect(again.body.errors[0].field).toBe('rows.0.code');

    const tariffs = await api()
      .post('/api/v1/imports/tariffs')
      .send({
        rows: [{ serviceCode: rows[0]!.code, scopeType: 'branch', scopeCode: 'NOPE', amountMinor: 100 }],
      });
    expect(tariffs.status).toBe(422);
    expect(tariffs.body.errors[0].field).toBe('rows.0.scopeCode');
    const tariffsOk = await api()
      .post('/api/v1/imports/tariffs')
      .send({ rows: [{ serviceCode: rows[0]!.code, scopeType: 'organization', amountMinor: 120000 }] });
    expect(tariffsOk.body).toEqual({ created: 1 });
  });
});
