import { createHash } from 'node:crypto';
import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import type { AbdmPatient, ConsentRequestInput } from '@hms/contracts';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { ENV, Env } from '../../../platform/config';
import { RequestContextStore } from '../../../platform/context';
import { FieldCipher } from '../../../platform/crypto';
import { DatabaseService, Db, newId } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { AppError, Errors } from '../../../platform/http';
import { EventHandlerRegistry, type PublishedEvent } from '../../../platform/events';
import { CredentialsVault, ProviderError, type Saved } from '../../integrations';
import { PatientsService } from '../../patients';
import { decrypt, encrypt, generateKeyMaterial } from '../domain/abdm-crypto';
import { abdm, ABDM_PATHS, type AbdmCredentials, abha } from '../domain/gateways';
import {
  abdmCareContexts,
  abdmConsentRequests,
  abdmConsents,
  abdmReceivedRecords,
  abdmTransfers,
  type CareContextRow,
  type ConsentRequestRow,
  type ConsentRow,
} from '../infrastructure/schema';
import { AbdmRecords } from './abdm-records';

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
type Body = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const CLOSED = ['cancelled', 'entered_in_error'];
const md5 = (s: string) => createHash('md5').update(s).digest('hex');
const short = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/**
 * R16-41 ABDM in the sandbox (P16-3). HIP: ABHA verification and linking on the patient, a care context per visit
 * linked through the gateway, consent artefacts received, and records shared as encrypted FHIR documents only under
 * a granted, unexpired consent covering the visit, type and dates (IO-01), every share and refusal logged. HIU:
 * consent requests by staff, artefacts fetched when granted, records received, decrypted and shown read-only until
 * the consent's erase time.
 */
@Injectable()
export class AbdmService implements OnModuleInit {
  private readonly cipher: FieldCipher;

  constructor(
    private readonly db: DatabaseService,
    private readonly vault: CredentialsVault,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
    private readonly patients: PatientsService,
    private readonly records: AbdmRecords,
    private readonly registry: EventHandlerRegistry,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.cipher = new FieldCipher(Buffer.from(env.DATA_ENCRYPTION_KEY, 'base64'));
  }

  onModuleInit(): void {
    this.vault.registerTester('abdm', async (saved) => {
      await abdm.session(this.credentials(saved));
    });
    // New visits of patients with a verified ABHA become care contexts when they finish.
    this.registry.register({
      name: 'abdm',
      eventTypes: ['visit.completed', 'patient.discharged'],
      handle: (event) => this.onVisitEvent(event),
    });
  }

  private credentials(saved: Saved): AbdmCredentials {
    return {
      base: this.vault.base('abdm'),
      clientId: String(saved.settings.clientId),
      clientSecret: saved.secrets.clientSecret ?? '',
      cmId: String(saved.settings.cmId ?? 'sbx'),
    };
  }

  /** The organization's saved, switched-on ABDM connection, or a clear refusal. */
  private async connection(db: Db) {
    const saved = await this.vault.load(db, 'abdm');
    if (!saved || !saved.row.isEnabled)
      throw new AppError('invalid-state-transition', 'Connect ABDM first (Integrations).', undefined, {
        code: 'abdm_not_connected',
      });
    return { saved, c: this.credentials(saved), bridge: this.vault.callbackUrl(saved.row) };
  }

  private gatewayError(e: unknown): never {
    if (e instanceof ProviderError)
      throw Errors.invalidTransition(`ABDM did not accept the request: ${e.message}.`);
    throw e;
  }

  // ------------------------------------------------------------------------------------------------ the patient
  private async abhaIdentifiers(db: Db, patientId: string) {
    const r = await db.execute<{
      id: string;
      type: string;
      value: string;
      verification: 'document' | 'abdm' | null;
      verified_at: Date | null;
    }>(
      sql`SELECT id::text, type, value, verification, verified_at FROM app.patient_identifiers
           WHERE patient_id = ${patientId}::uuid AND is_active AND type IN ('abha_number', 'abha_address')
           ORDER BY created_at`,
    );
    const pick = (t: string) => {
      const x = r.rows.find((i) => i.type === t);
      return x
        ? {
            identifierId: x.id,
            value: x.value,
            verification: x.verification,
            verifiedAt: x.verified_at ? new Date(x.verified_at).toISOString() : null,
          }
        : null;
    };
    return { number: pick('abha_number'), address: pick('abha_address') };
  }

  private describeContext(c: CareContextRow) {
    return {
      id: c.id,
      encounterId: c.encounterId,
      reference: c.reference,
      display: c.display,
      hiTypes: c.hiTypes,
      linkStatus: c.linkStatus,
      linkError: c.linkError,
      linkedAt: c.linkedAt?.toISOString() ?? null,
    };
  }

  async patient(db: Db, tenantId: string, patientId: string): Promise<AbdmPatient> {
    await this.entitlements.assertFeature(db, tenantId, 'module.abdm');
    await this.patients.load(db, patientId);
    const ids = await this.abhaIdentifiers(db, patientId);
    const saved = await this.vault.load(db, 'abdm');
    const contexts = await db
      .select()
      .from(abdmCareContexts)
      .where(eq(abdmCareContexts.patientId, patientId))
      .orderBy(asc(abdmCareContexts.createdAt));
    return {
      connected: !!saved?.row.isEnabled,
      abhaNumber: ids.number,
      abhaAddress: ids.address,
      careContexts: contexts.map((c) => this.describeContext(c)),
    };
  }

  private async markVerified(
    db: Db,
    patientId: string,
    identifierIds: string[],
    method: 'document' | 'abdm',
  ) {
    await db.execute(
      sql`UPDATE app.patient_identifiers SET verification = ${method}, verified_at = now(), verified_by = ${actorId()}::uuid,
                 updated_at = now(), version = version + 1
           WHERE patient_id = ${patientId}::uuid AND id = ANY(${`{${identifierIds.join(',')}}`}::uuid[])
             AND type IN ('abha_number', 'abha_address') AND is_active`,
    );
  }

  /** Staff saw the patient's ABHA card or app. */
  async verifyDocument(db: Db, tenantId: string, patientId: string, identifierId: string) {
    await this.entitlements.assertFeature(db, tenantId, 'module.abdm');
    const p = await this.patients.loadActive(db, patientId);
    const ids = await this.abhaIdentifiers(db, patientId);
    if (![ids.number?.identifierId, ids.address?.identifierId].includes(identifierId))
      throw Errors.notFound('ABHA identifier');
    await this.markVerified(db, patientId, [identifierId], 'document');
    await this.audit.record(db, {
      tenantId,
      action: 'patient.abha_verified',
      resourceType: 'patient',
      resourceId: patientId,
      branchId: p.registrationBranchId,
      changes: { identifierId, method: 'document' },
    });
    await this.syncCareContexts(db, tenantId, patientId);
    return this.patient(db, tenantId, patientId);
  }

  async requestOtp(db: Db, tenantId: string, patientId: string, abhaNumber: string) {
    await this.entitlements.assertFeature(db, tenantId, 'module.abdm');
    const p = await this.patients.loadActive(db, patientId);
    const { c } = await this.connection(db);
    try {
      const token = await abdm.session(c);
      const r = await abha.requestOtp(this.env.INTEGRATION_ABHA_URL.replace(/\/$/, ''), token, abhaNumber);
      await this.audit.record(db, {
        tenantId,
        action: 'patient.abha_otp_requested',
        resourceType: 'patient',
        resourceId: patientId,
        branchId: p.registrationBranchId,
      });
      return r;
    } catch (e) {
      this.gatewayError(e);
    }
  }

  /** The patient confirms with the OTP; the ABHA number and address are recorded as verified by ABDM. */
  async verifyOtp(db: Db, tenantId: string, patientId: string, txnId: string, otp: string) {
    await this.entitlements.assertFeature(db, tenantId, 'module.abdm');
    const p = await this.patients.loadActive(db, patientId);
    const { c } = await this.connection(db);
    let profile: Awaited<ReturnType<typeof abha.verifyOtp>>;
    try {
      profile = await abha.verifyOtp(
        this.env.INTEGRATION_ABHA_URL.replace(/\/$/, ''),
        await abdm.session(c),
        txnId,
        otp,
      );
    } catch (e) {
      this.gatewayError(e);
    }
    let ids = await this.abhaIdentifiers(db, patientId);
    const digits = (v: string) => v.replace(/\D/g, '');
    if (ids.number && digits(ids.number.value) !== digits(profile.abhaNumber))
      throw Errors.conflict('The patient has a different ABHA number on record. Deactivate it first.');
    if (!ids.number)
      await this.patients.addIdentifier(db, tenantId, patientId, {
        type: 'abha_number',
        value: profile.abhaNumber,
      });
    if (profile.abhaAddress && !ids.address)
      await this.patients.addIdentifier(db, tenantId, patientId, {
        type: 'abha_address',
        value: profile.abhaAddress,
      });
    ids = await this.abhaIdentifiers(db, patientId);
    const verified = [ids.number?.identifierId, ids.address?.identifierId].filter((x): x is string => !!x);
    await this.markVerified(db, patientId, verified, 'abdm');
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
    const mismatches: ('name' | 'sex' | 'birth_year')[] = [];
    if (profile.name && norm(profile.name) !== norm(p.name)) mismatches.push('name');
    const sex =
      { M: 'male', F: 'female', O: 'other' }[profile.gender.toUpperCase()] ?? profile.gender.toLowerCase();
    if (profile.gender && sex !== p.sex) mismatches.push('sex');
    if (profile.yearOfBirth && p.birthDate && !p.birthDate.startsWith(profile.yearOfBirth))
      mismatches.push('birth_year');
    await this.audit.record(db, {
      tenantId,
      action: 'patient.abha_verified',
      resourceType: 'patient',
      resourceId: patientId,
      branchId: p.registrationBranchId,
      changes: { method: 'abdm', mismatches },
    });
    await this.syncCareContexts(db, tenantId, patientId);
    return { abhaNumber: profile.abhaNumber, abhaAddress: profile.abhaAddress, mismatches };
  }

  // ------------------------------------------------------------------------------------------------ care contexts
  /** One care context per visit with records, for a patient with a verified ABHA; their HI types kept current. */
  async syncCareContexts(db: Db, tenantId: string, patientId: string): Promise<CareContextRow[]> {
    const ids = await this.abhaIdentifiers(db, patientId);
    if (!ids.number?.verification && !ids.address?.verification) return [];
    const visits = await db.execute<{
      id: string;
      number: string;
      type: string;
      service_date: string;
      doctor: string | null;
    }>(
      sql`SELECT e.id::text, e.number, e.type, e.service_date::text, u.name AS doctor
            FROM app.encounters e LEFT JOIN app.memberships m ON m.id = e.doctor_membership_id
            LEFT JOIN identity.users u ON u.id = m.user_id
           WHERE e.patient_id = ${patientId}::uuid AND e.status <> ALL(${`{${CLOSED.join(',')}}`}::text[])`,
    );
    const types = await this.records.hiTypesOf(
      db,
      visits.rows.map((v) => v.id),
    );
    const existing = await db
      .select()
      .from(abdmCareContexts)
      .where(eq(abdmCareContexts.patientId, patientId));
    const label: Record<string, string> = {
      opd: 'OPD visit',
      direct: 'Diagnostics visit',
      ipd: 'Admission',
      emergency: 'Emergency visit',
    };
    for (const v of visits.rows) {
      const hiTypes = types.get(v.id) ?? [];
      if (!hiTypes.length) continue;
      const had = existing.find((c) => c.encounterId === v.id);
      if (had) {
        if (had.hiTypes.join() !== hiTypes.join())
          await db
            .update(abdmCareContexts)
            .set({
              hiTypes,
              updatedAt: new Date(),
              // New kinds of records are announced again.
              ...(had.linkStatus === 'linked' ? { linkStatus: 'pending' as const, linkedAt: null } : {}),
            })
            .where(eq(abdmCareContexts.id, had.id));
        continue;
      }
      await db.insert(abdmCareContexts).values({
        id: newId(),
        tenantId,
        patientId,
        encounterId: v.id,
        reference: v.number,
        display: `${label[v.type] ?? 'Visit'} ${v.service_date}${v.doctor ? `, ${v.doctor}` : ''}`.slice(
          0,
          200,
        ),
        hiTypes,
        linkStatus: 'pending',
      });
    }
    return db.select().from(abdmCareContexts).where(eq(abdmCareContexts.patientId, patientId));
  }

  /** HIP-initiated linking: a link token for the patient, then the pending care contexts are added with it. */
  async linkCareContexts(db: Db, tenantId: string, patientId: string) {
    await this.entitlements.assertFeature(db, tenantId, 'module.abdm');
    const p = await this.patients.loadActive(db, patientId);
    const { c, saved } = await this.connection(db);
    const ids = await this.abhaIdentifiers(db, patientId);
    if (!ids.number?.verification && !ids.address?.verification)
      throw Errors.invalidTransition('Verify the patient’s ABHA first.');
    const contexts = (await this.syncCareContexts(db, tenantId, patientId)).filter(
      (x) => x.linkStatus === 'pending' || x.linkStatus === 'failed',
    );
    if (!contexts.length) return this.patient(db, tenantId, patientId);
    try {
      const requestId = await abdm.post(
        c,
        ABDM_PATHS.linkToken,
        {
          abhaNumber: ids.number ? Number(ids.number.value.replace(/\D/g, '')) : undefined,
          abhaAddress: ids.address?.value,
          name: p.name,
          gender: ({ male: 'M', female: 'F', other: 'O' } as Record<string, string>)[p.sex] ?? 'U',
          yearOfBirth: p.birthDate ? Number(p.birthDate.slice(0, 4)) : undefined,
        },
        { 'X-HIP-ID': String(saved.settings.hipId) },
      );
      await db
        .update(abdmCareContexts)
        .set({ linkStatus: 'requested', linkRequestId: requestId, linkError: null, updatedAt: new Date() })
        .where(
          inArray(
            abdmCareContexts.id,
            contexts.map((x) => x.id),
          ),
        );
    } catch (e) {
      await db
        .update(abdmCareContexts)
        .set({ linkStatus: 'failed', linkError: short(e), updatedAt: new Date() })
        .where(
          inArray(
            abdmCareContexts.id,
            contexts.map((x) => x.id),
          ),
        );
    }
    await this.audit.record(db, {
      tenantId,
      action: 'abdm.care_contexts_link_requested',
      resourceType: 'patient',
      resourceId: patientId,
      branchId: p.registrationBranchId,
      changes: { careContexts: contexts.map((x) => x.reference) },
    });
    return this.patient(db, tenantId, patientId);
  }

  private async onVisitEvent(event: PublishedEvent): Promise<void> {
    if (!event.tenantId) return;
    const tenantId = event.tenantId;
    await this.db.tenantTransaction(tenantId, async (db) => {
      if (!(await this.entitlements.isFeatureEnabled(db, tenantId, 'module.abdm'))) return;
      const saved = await this.vault.load(db, 'abdm');
      if (!saved?.row.isEnabled) return;
      const r = await db.execute<{ patient_id: string }>(
        event.aggregateType === 'admission'
          ? sql`SELECT patient_id::text FROM app.admissions WHERE id = ${event.aggregateId}::uuid`
          : sql`SELECT patient_id::text FROM app.encounters WHERE id = ${event.aggregateId}::uuid`,
      );
      const patientId = r.rows[0]?.patient_id;
      if (!patientId) return;
      const ids = await this.abhaIdentifiers(db, patientId);
      if (!ids.number?.verification && !ids.address?.verification) return;
      await this.linkCareContexts(db, tenantId, patientId).catch(() => undefined);
    });
  }

  // ------------------------------------------------------------------------------------------------ bridge (gateway → us)
  /** Gateway callbacks are addressed by organization and the connection's random token (bridge URL). */
  async bridge<T>(tenantId: string, token: string, fn: (db: Db, saved: Saved) => Promise<T>): Promise<T> {
    return this.db.tenantTransaction(tenantId, async (db) => {
      const saved = await this.vault.load(db, 'abdm');
      if (!saved || saved.row.callbackToken !== token || !saved.row.isEnabled)
        throw Errors.notFound('Bridge');
      return fn(db, saved);
    });
  }

  async onLinkToken(tenantId: string, token: string, body: Body) {
    return this.bridge(tenantId, token, async (db, saved) => {
      const requestId = body?.response?.requestId as string | undefined;
      if (!requestId) throw Errors.badRequest('No requestId.');
      const contexts = await db
        .select()
        .from(abdmCareContexts)
        .where(
          and(eq(abdmCareContexts.linkRequestId, requestId), eq(abdmCareContexts.linkStatus, 'requested')),
        );
      if (!contexts.length) return { accepted: true };
      const fail = async (message: string) =>
        db
          .update(abdmCareContexts)
          .set({ linkStatus: 'failed', linkError: message.slice(0, 300), updatedAt: new Date() })
          .where(
            inArray(
              abdmCareContexts.id,
              contexts.map((x) => x.id),
            ),
          );
      if (body.error || !body.linkToken) {
        await fail(String(body.error?.message ?? 'ABDM gave no link token.'));
        return { accepted: true };
      }
      const patientId = contexts[0]!.patientId;
      const p = await this.patients.load(db, patientId);
      const ids = await this.abhaIdentifiers(db, patientId);
      try {
        await abdm.post(
          this.credentials(saved),
          ABDM_PATHS.linkCareContext,
          {
            abhaNumber: ids.number ? Number(ids.number.value.replace(/\D/g, '')) : undefined,
            abhaAddress: ids.address?.value,
            patient: [...new Set(contexts.flatMap((x) => x.hiTypes))].map((hiType) => {
              const list = contexts.filter((x) => x.hiTypes.includes(hiType));
              return {
                referenceNumber: p.uhid,
                display: p.name,
                careContexts: list.map((x) => ({ referenceNumber: x.reference, display: x.display })),
                hiType,
                count: list.length,
              };
            }),
          },
          { 'X-HIP-ID': String(saved.settings.hipId), 'X-LINK-TOKEN': String(body.linkToken) },
        );
        await db
          .update(abdmCareContexts)
          .set({ linkStatus: 'linked', linkedAt: new Date(), linkError: null, updatedAt: new Date() })
          .where(
            inArray(
              abdmCareContexts.id,
              contexts.map((x) => x.id),
            ),
          );
        await this.audit.record(db, {
          tenantId,
          action: 'abdm.care_contexts_linked',
          resourceType: 'patient',
          resourceId: patientId,
          changes: { careContexts: contexts.map((x) => x.reference) },
        });
      } catch (e) {
        await fail(short(e));
      }
      return { accepted: true };
    });
  }

  /** The gateway's answer to a link: an error marks the care contexts failed. */
  async onCareContextLinked(tenantId: string, token: string, body: Body) {
    return this.bridge(tenantId, token, async (db) => {
      if (!body?.error) return { accepted: true };
      const refs = ((body.careContexts ?? body.patient?.careContexts ?? []) as { referenceNumber?: string }[])
        .map((x) => x.referenceNumber)
        .filter((x): x is string => !!x);
      if (refs.length)
        await db
          .update(abdmCareContexts)
          .set({
            linkStatus: 'failed',
            linkedAt: null,
            linkError: String(body.error.message ?? 'Linking failed.').slice(0, 300),
            updatedAt: new Date(),
          })
          .where(inArray(abdmCareContexts.reference, refs));
      return { accepted: true };
    });
  }

  private async patientByAbha(db: Db, abhaAddress: string): Promise<string | null> {
    const r = await db.execute<{ patient_id: string }>(
      sql`SELECT patient_id::text FROM app.patient_identifiers
           WHERE is_active AND type = 'abha_address' AND lower(value) = lower(${abhaAddress}) LIMIT 1`,
    );
    return r.rows[0]?.patient_id ?? null;
  }

  /** HIP: a consent artefact (granted, revoked, expired or denied) notified by the gateway. */
  async hipConsentNotify(tenantId: string, token: string, body: Body) {
    return this.bridge(tenantId, token, async (db, saved) => {
      const n = body?.notification ?? {};
      const d = n.consentDetail ?? {};
      const consentId = String(n.consentId ?? d.consentId ?? '');
      if (!consentId) throw Errors.badRequest('No consent id.');
      const status = String(n.status ?? '').toLowerCase() as ConsentRow['status'];
      if (!['granted', 'revoked', 'expired', 'denied'].includes(status))
        throw Errors.badRequest('Unknown status.');
      const [had] = await db
        .select()
        .from(abdmConsents)
        .where(and(eq(abdmConsents.role, 'hip'), eq(abdmConsents.consentId, consentId)));
      if (had) {
        await db
          .update(abdmConsents)
          .set({ status, updatedAt: new Date(), version: had.version + 1 })
          .where(eq(abdmConsents.id, had.id));
      } else {
        if (status === 'granted' && (!d.patient?.id || !d.permission?.dateRange))
          throw Errors.badRequest('The consent artefact is incomplete.');
        const abhaAddress = String(d.patient?.id ?? '');
        await db.insert(abdmConsents).values({
          id: newId(),
          tenantId,
          role: 'hip',
          consentId,
          patientId: abhaAddress ? await this.patientByAbha(db, abhaAddress) : null,
          abhaAddress: abhaAddress || '-',
          hipId: d.hip?.id ?? null,
          status,
          purpose: String(d.purpose?.code ?? ''),
          hiTypes: (d.hiTypes as string[] | undefined) ?? [],
          dateFrom: new Date(d.permission?.dateRange?.from ?? 0),
          dateTo: new Date(d.permission?.dateRange?.to ?? 0),
          dataEraseAt: d.permission?.dataEraseAt ? new Date(d.permission.dataEraseAt) : null,
          careContexts: (
            (d.careContexts as { patientReference: string; careContextReference: string }[]) ?? []
          ).map((x) => ({
            patientReference: x.patientReference,
            careContextReference: x.careContextReference,
          })),
        });
      }
      await this.audit.record(db, {
        tenantId,
        action: 'abdm.consent_notified',
        resourceType: 'abdm_consent',
        resourceId: consentId,
        changes: { role: 'hip', status },
      });
      await abdm
        .post(this.credentials(saved), ABDM_PATHS.consentOnNotifyHip, {
          acknowledgement: { status: 'ok', consentId },
          response: { requestId: body?.requestId ?? null },
        })
        .catch(() => undefined);
      return { accepted: true };
    });
  }

  private async logTransfer(
    db: Db,
    tenantId: string,
    t: {
      consentRef: string | null;
      consentId: string;
      direction: 'sent' | 'received';
      transactionId: string;
      careContexts?: string[];
      entryCount?: number;
      outcome: 'delivered' | 'failed' | 'refused' | 'stored';
      error?: string | null;
    },
  ) {
    await db.insert(abdmTransfers).values({
      id: newId(),
      tenantId,
      consentRef: t.consentRef,
      consentId: t.consentId,
      direction: t.direction,
      transactionId: t.transactionId,
      careContexts: t.careContexts ?? [],
      entryCount: t.entryCount ?? 0,
      outcome: t.outcome,
      error: t.error?.slice(0, 300) ?? null,
    });
    await this.audit.record(db, {
      tenantId,
      action: t.direction === 'sent' ? 'abdm.records_shared' : 'abdm.records_received',
      resourceType: 'abdm_consent',
      resourceId: t.consentId,
      changes: { transactionId: t.transactionId, outcome: t.outcome, entries: t.entryCount ?? 0 },
    });
  }

  /**
   * HIP: a request for health information. IO-01: only under a granted consent artefact of ours that has not
   * expired, for the care contexts, HI types and dates it lists; otherwise refused and logged.
   */
  async hipHealthInformationRequest(tenantId: string, token: string, body: Body) {
    return this.bridge(tenantId, token, async (db, saved) => {
      const c = this.credentials(saved);
      const transactionId = String(body?.transactionId ?? '');
      const req = body?.hiRequest ?? {};
      const consentId = String(req.consent?.id ?? '');
      if (!transactionId || !consentId) throw Errors.badRequest('No transaction or consent.');
      const [consent] = await db
        .select()
        .from(abdmConsents)
        .where(and(eq(abdmConsents.role, 'hip'), eq(abdmConsents.consentId, consentId)));
      const from = new Date(req.dateRange?.from ?? NaN);
      const to = new Date(req.dateRange?.to ?? NaN);
      const key = req.keyMaterial?.dhPublicKey?.keyValue as string | undefined;
      const nonce = req.keyMaterial?.nonce as string | undefined;
      const refusal = !consent
        ? 'No consent artefact with this id was notified to us.'
        : consent.status !== 'granted'
          ? `The consent is ${consent.status}.`
          : consent.dataEraseAt && consent.dataEraseAt <= new Date()
            ? 'The consent has expired.'
            : Number.isNaN(from.getTime()) ||
                Number.isNaN(to.getTime()) ||
                from < consent.dateFrom ||
                to > consent.dateTo
              ? 'The requested dates are outside the consent.'
              : !key || !nonce || !req.dataPushUrl
                ? 'The request has no key material or data push URL.'
                : null;
      const ackRequest = (status: 'ACKNOWLEDGED' | 'ERRORED', error?: string) =>
        abdm
          .post(c, ABDM_PATHS.hiOnRequest, {
            hiRequest: { transactionId, sessionStatus: status },
            ...(error ? { error: { code: 'ABDM-1000', message: error } } : {}),
            response: { requestId: body?.requestId ?? null },
          })
          .catch(() => undefined);
      if (refusal) {
        await this.logTransfer(db, tenantId, {
          consentRef: consent?.id ?? null,
          consentId,
          direction: 'sent',
          transactionId,
          outcome: 'refused',
          error: refusal,
        });
        await ackRequest('ERRORED', refusal);
        return { accepted: false, reason: refusal };
      }
      await ackRequest('ACKNOWLEDGED');
      const refs = consent!.careContexts.map((x) => x.careContextReference);
      const contexts = refs.length
        ? await db.select().from(abdmCareContexts).where(inArray(abdmCareContexts.reference, refs))
        : [];
      const own = generateKeyMaterial();
      const entries: { content: string; media: string; checksum: string; careContextReference: string }[] =
        [];
      const statuses: { careContextReference: string; hiStatus: string; description: string }[] = [];
      for (const cc of contexts) {
        // Only the HI types both consented to and held for the visit.
        const types = cc.hiTypes.filter((t) => consent!.hiTypes.includes(t));
        const bundles = await this.records.bundles(db, tenantId, cc.encounterId, types, { from, to });
        for (const { bundle } of bundles) {
          const plain = JSON.stringify(bundle);
          entries.push({
            content: encrypt(plain, own, { publicKey: key!, nonce: nonce! }),
            media: 'application/fhir+json',
            checksum: md5(plain),
            careContextReference: cc.reference,
          });
        }
        statuses.push({
          careContextReference: cc.reference,
          hiStatus: bundles.length ? 'DELIVERED' : 'OK',
          description: bundles.length ? `${bundles.length} documents` : 'No records in the consented range.',
        });
      }
      let outcome: 'delivered' | 'failed' = 'delivered';
      let error: string | null = null;
      try {
        await abdm.push(String(req.dataPushUrl), {
          pageNumber: 1,
          pageCount: 1,
          transactionId,
          entries,
          keyMaterial: {
            cryptoAlg: 'ECDH',
            curve: 'Curve25519',
            dhPublicKey: {
              expiry: new Date(Date.now() + 24 * 3600_000).toISOString(),
              parameters: 'Curve25519/32byte random key',
              keyValue: own.publicKey,
            },
            nonce: own.nonce,
          },
        });
      } catch (e) {
        outcome = 'failed';
        error = short(e);
      }
      await this.logTransfer(db, tenantId, {
        consentRef: consent!.id,
        consentId,
        direction: 'sent',
        transactionId,
        careContexts: contexts.map((x) => x.reference),
        entryCount: entries.length,
        outcome,
        error,
      });
      await abdm
        .post(c, ABDM_PATHS.hiNotify, {
          notification: {
            consentId,
            transactionId,
            doneAt: new Date().toISOString(),
            notifier: { type: 'HIP', id: String(saved.settings.hipId) },
            statusNotification: {
              sessionStatus: outcome === 'delivered' ? 'TRANSFERRED' : 'FAILED',
              hipId: String(saved.settings.hipId),
              statusResponses: statuses.map((s) =>
                outcome === 'delivered' ? s : { ...s, hiStatus: 'ERRORED' },
              ),
            },
          },
        })
        .catch(() => undefined);
      return { accepted: true, entries: entries.length };
    });
  }

  // ------------------------------------------------------------------------------------------------ HIU (staff)
  async requestConsent(db: Db, tenantId: string, patientId: string, input: ConsentRequestInput) {
    await this.entitlements.assertFeature(db, tenantId, 'module.abdm');
    const p = await this.patients.loadActive(db, patientId);
    const { c, saved } = await this.connection(db);
    if (!saved.settings.hiuId)
      throw Errors.invalidTransition('Add the facility’s HIU id to the ABDM connection.');
    const ids = await this.abhaIdentifiers(db, patientId);
    if (!ids.address) throw Errors.invalidTransition('Record the patient’s ABHA address first.');
    const from = new Date(`${input.dateFrom}T00:00:00Z`);
    const to = new Date(`${input.dateTo}T23:59:59Z`);
    const expires = new Date(`${input.expiresAt}T23:59:59Z`);
    if (expires <= new Date())
      throw Errors.validation([{ field: 'expiresAt', code: 'past', message: 'Choose a future date.' }]);
    const me = actorId();
    const requester = me
      ? (
          await db.execute<{ name: string; registration_number: string | null }>(
            sql`SELECT u.name, dp.registration_number FROM app.memberships m JOIN identity.users u ON u.id = m.user_id
                LEFT JOIN app.doctor_profiles dp ON dp.membership_id = m.id WHERE m.id = ${me}::uuid`,
          )
        ).rows[0]
      : undefined;
    let requestId: string;
    try {
      requestId = await abdm.post(
        c,
        ABDM_PATHS.consentInit,
        {
          consent: {
            purpose: {
              text: input.purpose === 'CAREMGT' ? 'Care Management' : input.purpose,
              code: input.purpose,
            },
            patient: { id: ids.address.value },
            hiu: { id: String(saved.settings.hiuId) },
            requester: {
              name: requester?.name ?? 'Staff',
              identifier: {
                type: 'REGNO',
                value: requester?.registration_number ?? 'NA',
                system: 'https://www.mciindia.org',
              },
            },
            hiTypes: input.hiTypes,
            permission: {
              accessMode: 'VIEW',
              dateRange: { from: from.toISOString(), to: to.toISOString() },
              dataEraseAt: expires.toISOString(),
              frequency: { unit: 'HOUR', value: 1, repeats: 0 },
            },
          },
        },
        { 'X-HIU-ID': String(saved.settings.hiuId) },
      );
    } catch (e) {
      this.gatewayError(e);
    }
    const [row] = await db
      .insert(abdmConsentRequests)
      .values({
        id: newId(),
        tenantId,
        patientId,
        abhaAddress: ids.address.value,
        purpose: input.purpose,
        hiTypes: input.hiTypes,
        dateFrom: from,
        dateTo: to,
        expiresAt: expires,
        requestId,
        status: 'requested',
        requestedBy: me,
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'abdm.consent_requested',
      resourceType: 'patient',
      resourceId: patientId,
      branchId: p.registrationBranchId,
      changes: { purpose: input.purpose, hiTypes: input.hiTypes },
    });
    return (await this.describeRequests(db, [row!]))[0]!;
  }

  private describeConsent(
    c: ConsentRow,
    records: number,
    patient: { id: string; name: string; uhid: string } | null,
  ) {
    return {
      id: c.id,
      role: c.role,
      consentId: c.consentId,
      patient,
      abhaAddress: c.abhaAddress,
      hipId: c.hipId,
      status: c.status,
      purpose: c.purpose,
      hiTypes: c.hiTypes,
      dateFrom: c.dateFrom.toISOString(),
      dateTo: c.dateTo.toISOString(),
      dataEraseAt: c.dataEraseAt?.toISOString() ?? null,
      careContexts: c.careContexts,
      fetchedAt: c.fetchedAt?.toISOString() ?? null,
      records,
      createdAt: c.createdAt.toISOString(),
    };
  }

  private async recordCounts(db: Db, consentIds: string[]) {
    if (!consentIds.length) return new Map<string, number>();
    const r = await db.execute<{ consent_ref: string; n: number }>(
      sql`SELECT consent_ref::text, count(*)::int AS n FROM app.abdm_received_records
           WHERE consent_ref = ANY(${`{${consentIds.join(',')}}`}::uuid[]) GROUP BY consent_ref`,
    );
    return new Map(r.rows.map((x) => [x.consent_ref, Number(x.n)]));
  }

  private async describeRequests(db: Db, rows: ConsentRequestRow[]) {
    const consents = rows.length
      ? await db
          .select()
          .from(abdmConsents)
          .where(
            inArray(
              abdmConsents.requestRef,
              rows.map((r) => r.id),
            ),
          )
      : [];
    const counts = await this.recordCounts(
      db,
      consents.map((c) => c.id),
    );
    return rows.map((r) => ({
      id: r.id,
      patientId: r.patientId,
      abhaAddress: r.abhaAddress,
      purpose: r.purpose as ConsentRequestInput['purpose'],
      hiTypes: r.hiTypes,
      dateFrom: r.dateFrom.toISOString(),
      dateTo: r.dateTo.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      status: r.status,
      error: r.error,
      consents: consents
        .filter((c) => c.requestRef === r.id)
        .map((c) => this.describeConsent(c, counts.get(c.id) ?? 0, null)),
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async consentRequests(db: Db, tenantId: string, patientId: string) {
    await this.entitlements.assertFeature(db, tenantId, 'module.abdm');
    await this.patients.load(db, patientId);
    await this.purgeExpired(db);
    const rows = await db
      .select()
      .from(abdmConsentRequests)
      .where(eq(abdmConsentRequests.patientId, patientId))
      .orderBy(desc(abdmConsentRequests.createdAt));
    return { data: await this.describeRequests(db, rows) };
  }

  async receivedRecords(db: Db, tenantId: string, consentRowId: string) {
    await this.entitlements.assertFeature(db, tenantId, 'module.abdm');
    await this.purgeExpired(db);
    const [consent] = await db
      .select()
      .from(abdmConsents)
      .where(and(eq(abdmConsents.id, consentRowId), eq(abdmConsents.role, 'hiu')));
    if (!consent) throw Errors.notFound('Consent');
    const rows = await db
      .select()
      .from(abdmReceivedRecords)
      .where(eq(abdmReceivedRecords.consentRef, consent.id))
      .orderBy(asc(abdmReceivedRecords.receivedAt));
    if (consent.patientId)
      await this.audit.record(db, {
        tenantId,
        action: 'abdm.received_records_viewed',
        resourceType: 'patient',
        resourceId: consent.patientId,
        changes: { consentId: consent.consentId, records: rows.length },
      });
    return {
      data: rows.map((r) => ({
        id: r.id,
        careContextReference: r.careContextReference,
        receivedAt: r.receivedAt.toISOString(),
        bundle: r.bundle as { resourceType: string },
      })),
    };
  }

  /** ABDM requires received data to be erased at the consent's erase time or when it ends. */
  async purgeExpired(db: Db) {
    const ended = await db
      .select({ id: abdmConsents.id })
      .from(abdmConsents)
      .where(
        and(
          eq(abdmConsents.role, 'hiu'),
          sql`(${abdmConsents.status} <> 'granted' OR (${abdmConsents.dataEraseAt} IS NOT NULL AND ${abdmConsents.dataEraseAt} <= now()))`,
        ),
      );
    if (ended.length)
      await db.delete(abdmReceivedRecords).where(
        inArray(
          abdmReceivedRecords.consentRef,
          ended.map((e) => e.id),
        ),
      );
  }

  // ------------------------------------------------------------------------------------------------ bridge: HIU callbacks
  async hiuOnConsentInit(tenantId: string, token: string, body: Body) {
    return this.bridge(tenantId, token, async (db) => {
      const requestId = body?.response?.requestId as string | undefined;
      if (!requestId) throw Errors.badRequest('No requestId.');
      const [row] = await db
        .select()
        .from(abdmConsentRequests)
        .where(eq(abdmConsentRequests.requestId, requestId));
      if (!row) return { accepted: true };
      await db
        .update(abdmConsentRequests)
        .set(
          body.error || !body.consentRequest?.id
            ? {
                status: 'failed',
                error: String(body.error?.message ?? 'No consent request id.').slice(0, 300),
                updatedAt: new Date(),
              }
            : { consentRequestId: String(body.consentRequest.id), updatedAt: new Date() },
        )
        .where(eq(abdmConsentRequests.id, row.id));
      return { accepted: true };
    });
  }

  /** HIU: the patient decided. Granted artefacts are fetched; revoked or expired ones end (their data is erased). */
  async hiuConsentNotify(tenantId: string, token: string, body: Body) {
    return this.bridge(tenantId, token, async (db, saved) => {
      const n = body?.notification ?? {};
      const status = String(n.status ?? '').toLowerCase();
      const [req] = await db
        .select()
        .from(abdmConsentRequests)
        .where(eq(abdmConsentRequests.consentRequestId, String(n.consentRequestId ?? '')));
      const artefacts = ((n.consentArtefacts ?? []) as { id: string }[]).map((a) => String(a.id));
      if (req && ['granted', 'denied', 'expired', 'revoked'].includes(status))
        await db
          .update(abdmConsentRequests)
          .set({
            status: status as ConsentRequestRow['status'],
            updatedAt: new Date(),
            version: req.version + 1,
          })
          .where(eq(abdmConsentRequests.id, req.id));
      const c = this.credentials(saved);
      for (const consentId of artefacts) {
        const [had] = await db
          .select()
          .from(abdmConsents)
          .where(and(eq(abdmConsents.role, 'hiu'), eq(abdmConsents.consentId, consentId)));
        if (had) {
          if (['revoked', 'expired', 'denied'].includes(status))
            await db
              .update(abdmConsents)
              .set({
                status: status as ConsentRow['status'],
                updatedAt: new Date(),
                version: had.version + 1,
              })
              .where(eq(abdmConsents.id, had.id));
          continue;
        }
        if (status !== 'granted' || !req) continue;
        await db.insert(abdmConsents).values({
          id: newId(),
          tenantId,
          role: 'hiu',
          consentId,
          requestRef: req.id,
          patientId: req.patientId,
          abhaAddress: req.abhaAddress,
          status: 'granted',
          purpose: req.purpose,
          hiTypes: req.hiTypes,
          dateFrom: req.dateFrom,
          dateTo: req.dateTo,
          dataEraseAt: req.expiresAt,
          careContexts: [],
        });
        await abdm
          .post(c, ABDM_PATHS.consentFetch, { consentId }, { 'X-HIU-ID': String(saved.settings.hiuId) })
          .catch(() => undefined);
      }
      await this.purgeExpired(db);
      await abdm
        .post(
          c,
          ABDM_PATHS.consentOnNotifyHiu,
          {
            acknowledgement: artefacts.map((consentId) => ({ status: 'ok', consentId })),
            response: { requestId: body?.requestId ?? null },
          },
          { 'X-HIU-ID': String(saved.settings.hiuId ?? '') },
        )
        .catch(() => undefined);
      return { accepted: true };
    });
  }

  /** HIU: the artefact's details; the data is then requested with a fresh key pair. */
  async hiuOnConsentFetch(tenantId: string, token: string, body: Body) {
    return this.bridge(tenantId, token, async (db, saved) => {
      const d = body?.consent?.consentDetail ?? {};
      const consentId = String(d.consentId ?? '');
      const [row] = await db
        .select()
        .from(abdmConsents)
        .where(and(eq(abdmConsents.role, 'hiu'), eq(abdmConsents.consentId, consentId)));
      if (!row || row.status !== 'granted') return { accepted: true };
      const from = d.permission?.dateRange?.from ? new Date(d.permission.dateRange.from) : row.dateFrom;
      const to = d.permission?.dateRange?.to ? new Date(d.permission.dateRange.to) : row.dateTo;
      const keys = generateKeyMaterial();
      const bridge = this.vault.callbackUrl(saved.row);
      let hiRequestId: string | null;
      try {
        hiRequestId = await abdm.post(
          this.credentials(saved),
          ABDM_PATHS.hiRequest,
          {
            hiRequest: {
              consent: { id: consentId },
              dateRange: { from: from.toISOString(), to: to.toISOString() },
              dataPushUrl: `${bridge}/data-push`,
              keyMaterial: {
                cryptoAlg: 'ECDH',
                curve: 'Curve25519',
                dhPublicKey: {
                  expiry: new Date(Date.now() + 24 * 3600_000).toISOString(),
                  parameters: 'Curve25519/32byte random key',
                  keyValue: keys.publicKey,
                },
                nonce: keys.nonce,
              },
            },
          },
          { 'X-HIU-ID': String(saved.settings.hiuId ?? '') },
        );
      } catch {
        hiRequestId = null;
      }
      await db
        .update(abdmConsents)
        .set({
          hipId: d.hip?.id ?? row.hipId,
          hiTypes: (d.hiTypes as string[] | undefined) ?? row.hiTypes,
          dateFrom: from,
          dateTo: to,
          dataEraseAt: d.permission?.dataEraseAt ? new Date(d.permission.dataEraseAt) : row.dataEraseAt,
          careContexts: (
            (d.careContexts as { patientReference: string; careContextReference: string }[]) ?? []
          ).map((x) => ({
            patientReference: x.patientReference,
            careContextReference: x.careContextReference,
          })),
          hiRequestId,
          keyPrivateEnc: this.cipher.encrypt(keys.privateKey),
          keyNonce: keys.nonce,
          updatedAt: new Date(),
          version: row.version + 1,
        })
        .where(eq(abdmConsents.id, row.id));
      return { accepted: true };
    });
  }

  async hiuOnHealthInformationRequest(tenantId: string, token: string, body: Body) {
    return this.bridge(tenantId, token, async (db) => {
      const requestId = body?.response?.requestId as string | undefined;
      const transactionId = body?.hiRequest?.transactionId as string | undefined;
      if (requestId && transactionId)
        await db
          .update(abdmConsents)
          .set({ transactionId, updatedAt: new Date() })
          .where(and(eq(abdmConsents.role, 'hiu'), eq(abdmConsents.hiRequestId, requestId)));
      return { accepted: true };
    });
  }

  /** HIU: records pushed by the HIP, decrypted with the request's key pair and kept read-only. */
  async hiuDataPush(tenantId: string, token: string, body: Body) {
    return this.bridge(tenantId, token, async (db, saved) => {
      const transactionId = String(body?.transactionId ?? '');
      const [consent] = await db
        .select()
        .from(abdmConsents)
        .where(and(eq(abdmConsents.role, 'hiu'), eq(abdmConsents.transactionId, transactionId)));
      if (!consent || consent.status !== 'granted' || !consent.keyPrivateEnc || !consent.keyNonce) {
        await this.logTransfer(db, tenantId, {
          consentRef: consent?.id ?? null,
          consentId: consent?.consentId ?? '-',
          direction: 'received',
          transactionId: transactionId || '-',
          outcome: 'refused',
          error: 'No open request for this transaction.',
        });
        throw Errors.notFound('Transaction');
      }
      const sender = {
        publicKey: String(body?.keyMaterial?.dhPublicKey?.keyValue ?? ''),
        nonce: String(body?.keyMaterial?.nonce ?? ''),
      };
      const own = { privateKey: this.cipher.decrypt(consent.keyPrivateEnc), nonce: consent.keyNonce };
      const entries = (body?.entries ?? []) as { content?: string; careContextReference?: string }[];
      let stored = 0;
      const refs: string[] = [];
      let error: string | null = null;
      for (const e of entries) {
        try {
          const bundle = JSON.parse(decrypt(String(e.content), own, sender)) as Record<string, unknown>;
          if (bundle.resourceType !== 'Bundle') throw new Error('not a FHIR bundle');
          await db.insert(abdmReceivedRecords).values({
            id: newId(),
            tenantId,
            consentRef: consent.id,
            transactionId,
            careContextReference: String(e.careContextReference ?? '-'),
            bundle,
          });
          stored++;
          refs.push(String(e.careContextReference ?? '-'));
        } catch (x) {
          error = `An entry could not be read (${short(x)}).`;
        }
      }
      await db
        .update(abdmConsents)
        .set({ fetchedAt: new Date(), updatedAt: new Date() })
        .where(eq(abdmConsents.id, consent.id));
      await this.logTransfer(db, tenantId, {
        consentRef: consent.id,
        consentId: consent.consentId,
        direction: 'received',
        transactionId,
        careContexts: refs,
        entryCount: stored,
        outcome: stored ? 'stored' : 'failed',
        error,
      });
      await abdm
        .post(this.credentials(saved), ABDM_PATHS.hiNotify, {
          notification: {
            consentId: consent.consentId,
            transactionId,
            doneAt: new Date().toISOString(),
            notifier: { type: 'HIU', id: String(saved.settings.hiuId ?? '') },
            statusNotification: {
              sessionStatus: stored ? 'TRANSFERRED' : 'FAILED',
              hipId: consent.hipId ?? '',
              statusResponses: refs.map((careContextReference) => ({
                careContextReference,
                hiStatus: 'OK',
                description: 'Received',
              })),
            },
          },
        })
        .catch(() => undefined);
      return { accepted: true, stored };
    });
  }

  // ------------------------------------------------------------------------------------------------ oversight
  async consents(db: Db, tenantId: string) {
    this.access.assertOrganization('abdm:view');
    await this.entitlements.assertFeature(db, tenantId, 'module.abdm');
    await this.purgeExpired(db);
    const rows = await db.select().from(abdmConsents).orderBy(desc(abdmConsents.createdAt)).limit(500);
    const pids = [...new Set(rows.map((r) => r.patientId).filter((x): x is string => !!x))];
    const people = pids.length
      ? (
          await db.execute<{ id: string; name: string; uhid: string }>(
            sql`SELECT id::text, name, uhid FROM app.patients WHERE id = ANY(${`{${pids.join(',')}}`}::uuid[])`,
          )
        ).rows
      : [];
    const counts = await this.recordCounts(
      db,
      rows.map((r) => r.id),
    );
    return {
      data: rows.map((r) =>
        this.describeConsent(r, counts.get(r.id) ?? 0, people.find((p) => p.id === r.patientId) ?? null),
      ),
    };
  }

  async transfers(db: Db, tenantId: string) {
    this.access.assertOrganization('abdm:view');
    await this.entitlements.assertFeature(db, tenantId, 'module.abdm');
    const rows = await db.select().from(abdmTransfers).orderBy(desc(abdmTransfers.createdAt)).limit(500);
    return {
      data: rows.map((t) => ({
        id: t.id,
        consentId: t.consentId,
        direction: t.direction,
        transactionId: t.transactionId,
        careContexts: t.careContexts,
        entryCount: t.entryCount,
        outcome: t.outcome,
        error: t.error,
        createdAt: t.createdAt.toISOString(),
      })),
    };
  }

  /** Expired received data is erased (also on every read); run daily by the worker. */
  async purgeAll(tenantIds: string[]) {
    for (const t of tenantIds) await this.db.tenantTransaction(t, (db) => this.purgeExpired(db));
  }
}
