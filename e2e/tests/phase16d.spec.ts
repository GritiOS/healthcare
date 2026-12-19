import { readFileSync } from 'node:fs';
import { createServer, IncomingMessage, Server } from 'node:http';
import { generateKeyPairSync } from 'node:crypto';
import { expect, Page, test } from '@playwright/test';
import { decrypt, generateKeyMaterial } from '../../apps/api/src/modules/interop/domain/abdm-crypto';
import { PROVIDER_STUB_PORT } from '../env';
import { apiSession, linkFromMail, PASSWORD, signIn } from '../helpers';

/**
 * Phase 16D AC-D7: an analyzer set up and its HL7 results uploaded on screen (entered, not verified) → the image
 * archive and ABDM connected and tested on screen → a radiology order finds its study and opens the viewer → the
 * patient's ABHA checked against the card and the visit linked → the FHIR export downloaded → records shared under a
 * consent and seen in the ABDM log → a pre-authorization sent through the claims exchange.
 */
const capture = async (page: Page, name: string) => {
  if (process.env.CAPTURE_DIR)
    await page.screenshot({ path: `${process.env.CAPTURE_DIR}/${name}.png`, fullPage: true });
};

const WEB = 'http://localhost:5173';
const run = Date.now().toString(36);
const ownerEmail = `interop.${run}@example.test`;
const STUB = `http://127.0.0.1:${PROVIDER_STUB_PORT}`;
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
const card = (page: Page, title: string) =>
  page.locator('section', { has: page.getByRole('heading', { name: title, exact: true }) });

// ------------------------------------------------------------------------------------------------ stand-in services
const gateway: { path: string; headers: IncomingMessage['headers']; body: Record<string, unknown> }[] = [];
const pushes: Record<string, unknown>[] = [];
const studies = new Map<string, string>();
const nhcxCalls: string[] = [];
const payerKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
let stub: Server;
test.beforeAll(async () => {
  stub = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const json = (status: number, payload: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      const url = new URL(req.url ?? '/', 'http://x');
      const body = raw.startsWith('{') ? (JSON.parse(raw) as Record<string, unknown>) : {};
      if (url.pathname === '/api/hiecm/gateway/v3/sessions')
        return json(200, { accessToken: 'gw', expiresIn: 1200 });
      if (url.pathname.startsWith('/api/hiecm/')) {
        gateway.push({ path: url.pathname, headers: req.headers, body });
        return json(202, {});
      }
      if (url.pathname === '/hiu/push') {
        pushes.push(body);
        return json(202, {});
      }
      if (url.pathname === '/dicomweb/studies') {
        const acc = url.searchParams.get('AccessionNumber');
        const uid = acc ? studies.get(acc) : undefined;
        return json(200, uid ? [{ '0020000D': { vr: 'UI', Value: [uid] } }] : []);
      }
      if (url.pathname === '/nhcx/participant/auth/token/generate') return json(200, { access_token: 'hcx' });
      if (url.pathname === '/nhcx/participant/search')
        return json(200, {
          participants: [
            { encryption_cert: payerKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString() },
          ],
        });
      if (url.pathname.startsWith('/nhcx/')) {
        nhcxCalls.push(url.pathname);
        return json(202, {});
      }
      json(404, {});
    });
  });
  await new Promise<void>((resolve) => stub.listen(PROVIDER_STUB_PORT, '127.0.0.1', resolve));
});
test.afterAll(() => stub?.close());

test.use({ timezoneId: 'Asia/Kolkata', acceptDownloads: true });

test.describe.serial('Phase 16D: interoperability', () => {
  test('analyzer results → archive and ABDM connected → study linked → ABHA and visits → FHIR export → consented share → NHCX', async ({
    page,
  }) => {
    test.setTimeout(300_000);
    await page.goto(`${WEB}/signup`);
    await page.getByLabel('I am a').selectOption('hospital');
    await page.getByLabel('Clinic or hospital name').fill(`Lakeview Hospital ${run}`);
    await page.getByLabel('Your name').fill('Dr. Farah Siddiqui');
    await page.getByLabel('Your email').fill(ownerEmail);
    await page.getByLabel('Phone').fill('+919800000164');
    await page.getByLabel('Address').fill('8 Lake Road');
    await page.getByLabel('City').fill('Bhopal');
    await page.getByLabel('State').fill('Madhya Pradesh');
    await page.getByLabel('PIN code').fill('462001');
    await page.getByRole('button', { name: 'Start free trial' }).click();
    await expect(page.getByText(`Check ${ownerEmail}`)).toBeVisible();
    await page.goto(await linkFromMail(ownerEmail, '/accept-invitation'));
    await page.getByLabel('Choose a password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page).toHaveURL(/\/login/);
    const secret = await signIn(page, WEB, ownerEmail);

    // Set-up through the API (screens tested earlier): lab and radiology tests, a patient with an ABHA address, a
    // diagnostics visit with a blood count (sample received) and a chest X-ray.
    const api = await apiSession(ownerEmail, secret);
    const branchId = (await api.get<{ data: { id: string }[] }>('/api/v1/branches')).data[0]!.id;
    const cat = await api.send<{ id: string }>('POST', '/api/v1/masters/service-categories', {
      code: 'INV',
      name: 'Investigations',
    });
    const service = async (code: string, name: string, kind: string, definition: Record<string, unknown>) => {
      const s = await api.send<{ id: string }>('POST', '/api/v1/masters/services', {
        code,
        name,
        kind,
        categoryId: cat.id,
      });
      const d = await api.send<{ id: string; version: number }>(
        'POST',
        `/api/v1/services/${s.id}/investigation-definitions`,
        {},
      );
      const saved = await api.send<{ id: string; version: number }>(
        'PUT',
        `/api/v1/investigation-definitions/${d.id}`,
        { definition },
        d.version,
      );
      await api.send('POST', `/api/v1/investigation-definitions/${saved.id}/publish`, {}, saved.version);
      return s;
    };
    const cbc = await service('CBC', 'Blood count', 'lab', {
      kind: 'lab',
      sampleType: 'Blood',
      parameters: [
        { code: 'HB', name: 'Haemoglobin', type: 'numeric', unit: 'g/dL', ranges: [{ low: 12, high: 16 }] },
        {
          code: 'WBC',
          name: 'White cells',
          type: 'numeric',
          unit: '10^3/uL',
          ranges: [{ low: 4, high: 11 }],
        },
      ],
    });
    const xray = await service('XRC', 'Chest X-ray', 'radiology', {
      kind: 'radiology',
      sections: [{ key: 'findings', label: 'Findings' }],
    });
    const abhaAddress = `ravi.${run}@sbx`;
    const patient = await api.send<{ id: string; uhid: string }>('POST', '/api/v1/patients', {
      branchId,
      name: 'Ravi Shankar',
      sex: 'male',
      birthDate: '1970-03-15',
    });
    await api.send('POST', `/api/v1/patients/${patient.id}/identifiers`, {
      type: 'abha_address',
      value: abhaAddress,
    });
    const visit = await api.send<{ id: string }>('POST', '/api/v1/visits/direct', {
      branchId,
      patientId: patient.id,
    });
    const orders = await api.send<{ data: { id: string; number: string; service: { id: string } }[] }>(
      'POST',
      `/api/v1/visits/${visit.id}/orders`,
      { items: [{ serviceId: cbc.id }, { serviceId: xray.id }] },
    );
    const labOrder = orders.data.find((o) => o.service.id === cbc.id)!;
    const xrayOrder = orders.data.find((o) => o.service.id === xray.id)!;
    const col = await api.send<{ data: { id: string; number: string; version: number }[] }>(
      'POST',
      '/api/v1/lab/collect',
      {
        orderIds: [labOrder.id],
      },
    );
    const specimen = col.data[0]!;
    await api.send('POST', `/api/v1/specimens/${specimen.id}/receive`, {}, specimen.version);
    await page.reload();

    // An analyzer and its HL7 results on screen: entered for verification, never verified by the interface.
    await nav(page, 'Lab analyzers');
    await page.getByRole('button', { name: 'New analyzer' }).click();
    const add = page.getByRole('dialog', { name: 'New analyzer' });
    await add.getByLabel('Branch').selectOption(branchId);
    await add.getByLabel('Code', { exact: true }).fill('XL200');
    await add.getByLabel('Name').fill('Haematology analyzer');
    await add.getByLabel('Code map').fill('HGB = HB\nWBC = WBC');
    await add.getByRole('button', { name: 'Add analyzer' }).click();
    const row = page.getByRole('row', { name: /XL200/ });
    await expect(row).toContainText('Haematology analyzer');
    await row.getByRole('button', { name: 'Upload results' }).click();
    const upload = page.getByRole('dialog', { name: 'Results from XL200' });
    await upload
      .getByLabel('HL7 message')
      .fill(
        [
          'MSH|^~\\&|XL200|LAB|HMS|LAKEVIEW|20261219101500||ORU^R01^ORU_R01|E2E-1|P|2.5.1',
          `OBR|1||${specimen.number}|CBC^Blood count`,
          'OBX|1|NM|HGB^Haemoglobin||11.2|g/dL|12-16|L|||F',
          'OBX|2|NM|WBC^White cells||6.4|10*3/uL|4-11|N|||F',
          'OBX|3|NM|PLT^Platelets||220|10*3/uL||||F',
        ].join('\n'),
      );
    await upload.getByRole('button', { name: 'Enter results' }).click();
    await expect(upload.getByText(`2 values entered for verification (${labOrder.number}).`)).toBeVisible();
    await expect(upload.getByRole('row', { name: /PLT/ })).toContainText(
      'No mapping for this analyzer code.',
    );
    await capture(page, 'lab-analyzer-upload');
    await upload.getByRole('button', { name: 'Close' }).click();
    // A person verifies (the owner may verify their own entry in this test branch).
    await api.send('PUT', '/api/v1/settings/lab.allowSelfVerification', {
      scopeType: 'branch',
      scopeId: branchId,
      value: true,
    });
    const form = await api.get<{ versions: { id: string; version: number; status: string }[] }>(
      `/api/v1/orders/${labOrder.id}/result-form`,
    );
    expect(form.versions[0]!.status).toBe('entered');
    await api.send(
      'POST',
      `/api/v1/lab/results/${form.versions[0]!.id}/verify`,
      {},
      form.versions[0]!.version,
    );

    // The image archive and ABDM connected and tested on screen.
    await nav(page, 'Integrations');
    const pacs = card(page, 'Image archive (DICOMweb)');
    await pacs.getByLabel('DICOMweb address (QIDO-RS/WADO-RS)').fill(`${STUB}/dicomweb`);
    await pacs.getByLabel('Viewer address').fill('https://viewer.example/?study={study}');
    await pacs.getByRole('button', { name: 'Save' }).click();
    await expect(pacs.getByText('Saved.', { exact: true })).toBeVisible();
    await pacs.getByRole('button', { name: 'Test connection' }).click();
    await expect(pacs.getByText('Connected.', { exact: true })).toBeVisible();
    const abdm = card(page, 'ABDM (sandbox until certified)');
    await abdm.getByLabel('Client ID').fill('SBX_E2E');
    await abdm.getByLabel('Client secret').fill('abdm-e2e-secret');
    await abdm.getByLabel('HIP ID (facility id)').fill('HIP-LAKEVIEW');
    await abdm.getByLabel('Facility name').fill('Lakeview Hospital');
    await abdm.getByLabel('HIU ID (to request records)').fill('HIU-LAKEVIEW');
    await abdm.getByLabel('Consent manager').fill('sbx');
    await abdm.getByRole('button', { name: 'Save' }).click();
    await expect(abdm.getByText('Saved.', { exact: true })).toBeVisible();
    await abdm.getByRole('button', { name: 'Test connection' }).click();
    await expect(abdm.getByText('Connected.', { exact: true })).toBeVisible();
    const bridge = await abdm.getByLabel('Callback address').inputValue();
    await capture(page, 'integrations-interop');

    // The X-ray finds its study by accession number and opens in the archive's viewer.
    studies.set(xrayOrder.number, '1.2.840.113619.2.55.3.2831164355');
    await nav(page, 'Radiology');
    await page
      .getByRole('row', { name: new RegExp(xrayOrder.number) })
      .getByRole('button', { name: 'Start exam' })
      .click();
    await page.getByRole('tab', { name: 'In progress' }).click();
    await page
      .getByRole('row', { name: new RegExp(xrayOrder.number) })
      .getByRole('button', { name: 'Report' })
      .click();
    const report = page.getByRole('dialog', { name: new RegExp(xrayOrder.number) });
    await expect(report.getByText(`No study linked (accession ${xrayOrder.number})`)).toBeVisible();
    // The archive's viewer replaces the free image link.
    await expect(report.getByLabel('Image link (optional, https)')).toHaveCount(0);
    await report.getByRole('button', { name: 'Find study in archive' }).click();
    await expect(report.getByRole('link', { name: 'Open in viewer' })).toHaveAttribute(
      'href',
      'https://viewer.example/?study=1.2.840.113619.2.55.3.2831164355',
    );
    await capture(page, 'radiology-archive');
    await page.keyboard.press('Escape');

    // The ABHA checked against the card, then the visit linked to it through the gateway.
    await page.goto(`${WEB}/patients/${patient.id}`);
    await page.getByRole('tab', { name: 'ABDM' }).click();
    await expect(page.getByText(abhaAddress)).toBeVisible();
    await page.getByRole('button', { name: 'I have seen the ABHA card' }).click();
    await expect(page.getByText('Seen on ABHA card')).toBeVisible();
    const visits = card(page, 'Visits linked to ABHA');
    await expect(visits.getByRole('row', { name: /Diagnostics visit/ })).toContainText('Diagnostic report');
    await visits.getByRole('button', { name: 'Link visits' }).click();
    await expect(visits.getByText('Linking…')).toBeVisible();
    const tokenCall = gateway.filter((g) => g.path === '/api/hiecm/v3/token/generate-token').at(-1)!;
    const answered = await fetch(`${bridge}/api/v3/hip/token/on-generate-token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        linkToken: 'e2e-link-token',
        response: { requestId: tokenCall.headers['request-id'] },
      }),
    });
    expect(answered.status).toBe(202);
    await page.reload();
    await page.getByRole('tab', { name: 'ABDM' }).click();
    await expect(card(page, 'Visits linked to ABHA').getByText('Linked', { exact: true })).toBeVisible();
    await capture(page, 'patient-abdm');

    // The FHIR export of the patient: a searchset with the patient, the visit and the verified report.
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'FHIR export' }).click(),
    ]);
    const bundle = JSON.parse(readFileSync((await download.path())!, 'utf8')) as {
      type: string;
      entry: { resource: { resourceType: string; identifier?: { value: string }[]; status?: string } }[];
    };
    expect(bundle.type).toBe('searchset');
    const types = bundle.entry.map((e) => e.resource.resourceType);
    expect(types).toEqual(
      expect.arrayContaining(['Patient', 'Encounter', 'DiagnosticReport', 'Observation', 'Organization']),
    );
    expect(
      bundle.entry.find((e) => e.resource.resourceType === 'Patient')!.resource.identifier![0]!.value,
    ).toBe(patient.uhid);

    // A consent from the patient's ABHA app, then a request for the records: shared encrypted, and logged.
    const careContext = (
      await api.get<{ careContexts: { reference: string }[] }>(`/api/v1/abdm/patients/${patient.id}`)
    ).careContexts[0]!.reference;
    const post = (path: string, body: unknown) =>
      fetch(`${bridge}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect(
      (
        await post('/api/v3/consent/request/hip/notify', {
          requestId: 'n-1',
          notification: {
            consentId: `consent-${run}`,
            status: 'GRANTED',
            consentDetail: {
              consentId: `consent-${run}`,
              patient: { id: abhaAddress },
              hip: { id: 'HIP-LAKEVIEW' },
              hiTypes: ['DiagnosticReport'],
              careContexts: [{ patientReference: patient.uhid, careContextReference: careContext }],
              purpose: { code: 'CAREMGT' },
              permission: {
                dateRange: { from: '2020-01-01T00:00:00Z', to: '2030-01-01T00:00:00Z' },
                dataEraseAt: '2030-01-01T00:00:00Z',
              },
            },
          },
        })
      ).status,
    ).toBe(202);
    const hiu = generateKeyMaterial();
    await post('/api/v3/hip/health-information/request', {
      requestId: 'r-1',
      transactionId: `txn-${run}`,
      hiRequest: {
        consent: { id: `consent-${run}` },
        dateRange: { from: '2021-01-01T00:00:00Z', to: '2029-01-01T00:00:00Z' },
        dataPushUrl: `${STUB}/hiu/push`,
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
    const push = pushes.at(-1) as {
      entries: { content: string }[];
      keyMaterial: { dhPublicKey: { keyValue: string }; nonce: string };
    };
    const doc = JSON.parse(
      decrypt(push.entries[0]!.content, hiu, {
        publicKey: push.keyMaterial.dhPublicKey.keyValue,
        nonce: push.keyMaterial.nonce,
      }),
    ) as { type: string; entry: { resource: { resourceType: string } }[] };
    expect(doc.type).toBe('document');
    expect(doc.entry[0]!.resource.resourceType).toBe('Composition');
    await nav(page, 'ABDM');
    await expect(card(page, 'Consents').getByRole('row', { name: /Ravi Shankar/ })).toContainText('granted');
    await expect(
      card(page, 'Sharing log').getByRole('row', { name: new RegExp(`consent-${run}`) }),
    ).toContainText('delivered');
    await capture(page, 'abdm-log');

    // A pre-authorization sent to the payer through the claims exchange.
    const hospitalKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
    await api.send('PUT', '/api/v1/integrations/credentials', {
      provider: 'nhcx',
      participantCode: 'lakeview@hcx',
      username: 'lakeview',
      password: 'hcx-e2e',
      privateKey: hospitalKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    });
    const payer = await api.send<{ id: string }>('POST', '/api/v1/payers', {
      code: 'NHI',
      name: 'National Health Insurance',
      kind: 'insurer',
      nhcxCode: 'nhi@hcx',
    });
    const withCov = await api.send<{ coverages: { id: string }[] }>(
      'POST',
      `/api/v1/patients/${patient.id}/coverages`,
      {
        payerId: payer.id,
        policyNumber: `POL-${run}`,
        memberId: 'M-1',
      },
    );
    const ipVisit = await api.send<{ id: string }>('POST', '/api/v1/visits/direct', {
      branchId,
      patientId: patient.id,
    });
    let pa = await api.send<{ id: string; version: number }>('POST', '/api/v1/preauthorizations', {
      encounterId: ipVisit.id,
      coverageId: withCov.coverages.at(-1)!.id,
      requestedMinor: 4500000,
      diagnosis: 'Fracture of the left femur',
      treatment: 'Open reduction and internal fixation',
      expectedDays: 4,
    });
    pa = await api.send('POST', `/api/v1/preauthorizations/${pa.id}/submit`, {}, pa.version);
    await page.goto(`${WEB}/preauthorizations/${pa.id}`);
    const exchange = card(page, 'Claims exchange (NHCX)');
    await expect(exchange.getByText('Not sent through the exchange.')).toBeVisible();
    await exchange.getByRole('button', { name: 'Send through NHCX' }).click();
    await expect(exchange.getByRole('row', { name: /nhi@hcx/ })).toContainText('Sent');
    expect(nhcxCalls).toContain('/nhcx/preauth/submit');
    await capture(page, 'preauth-nhcx');
  });
});
