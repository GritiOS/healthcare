import { randomUUID } from 'node:crypto';
import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import type { NhcxSubmission } from '@hms/contracts';
import { and, desc, eq } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { ENV, Env } from '../../../platform/config';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db, newId } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { AppError, Errors } from '../../../platform/http';
import { CredentialsVault, ProviderError } from '../../integrations';
import { claim, coverage, encounter, type Fhir, fullUrl, organization, patient } from '../domain/fhir';
import { jweDecrypt, jweEncrypt, nhcx, NHCX_PATHS } from '../domain/gateways';
import { nhcxSubmissions, type SubmissionRow } from '../infrastructure/schema';
import { FhirSource } from './fhir-source';

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
type Use = 'claim' | 'preauthorization';

/**
 * R16-44 National Health Claims Exchange (P16-4): claim and pre-authorization bundles (FHIR, NRCeS claim profiles)
 * from the 15A records, and their submission through the HCX protocol (JWE, RSA-OAEP-256 and A256GCM, to the
 * payer's certificate from the participant registry) once the organization is onboarded; the payer's answer comes
 * to the bridge address and is recorded with the submission.
 */
@Injectable()
export class NhcxService implements OnModuleInit {
  constructor(
    private readonly db: DatabaseService,
    private readonly vault: CredentialsVault,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
    private readonly source: FhirSource,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    this.vault.registerTester('nhcx', async (saved) => {
      const base = this.vault.base('nhcx');
      if (!base) throw new ProviderError('the exchange address is not configured on this server');
      await nhcx.token(base, String(saved.settings.username), saved.secrets.password ?? '');
    });
  }

  private async facts(db: Db, use: Use, id: string, permission: string) {
    const c =
      use === 'claim'
        ? (await this.source.claims(db, { ids: [id] }))[0]
        : await this.source.preauthorization(db, id);
    if (!c) throw Errors.notFound(use === 'claim' ? 'Claim' : 'Pre-authorization');
    const chain = await this.access.chain(db, 'branch', c.branchId);
    if (!chain) throw Errors.notFound('Branch');
    this.access.assert(permission, chain, use === 'claim' ? 'Claim' : 'Pre-authorization');
    return c;
  }

  /** The claim (or pre-authorization) as an NHCX claim bundle with the resources it refers to. */
  async bundle(db: Db, tenantId: string, use: Use, id: string): Promise<Fhir> {
    await this.entitlements.assertFeature(db, tenantId, 'module.insurance');
    const c = await this.facts(db, use, id, 'insurance:view');
    const b = this.source.base(tenantId);
    const [p, visits, coverages, orgs] = await Promise.all([
      this.source.patient(db, c.patientId),
      this.source.encounters(db, { ids: [c.encounterId] }),
      this.source.coverages(db, { ids: [c.coverageId] }),
      this.source.organizations(db, [c.branchId, c.payerId]),
    ]);
    const resources: Fhir[] = [
      claim(b, c),
      ...(p ? [patient(b, p)] : []),
      ...visits.map((e) => encounter(b, e)),
      ...coverages.map((x) => coverage(b, { ...x, payerId: c.payerId })),
      ...orgs.map((o) => organization(b, o)),
    ];
    await this.audit.record(db, {
      tenantId,
      action: use === 'claim' ? 'claim.bundle_exported' : 'preauth.bundle_exported',
      resourceType: use === 'claim' ? 'claim' : 'preauthorization',
      resourceId: id,
      branchId: c.branchId,
    });
    return {
      resourceType: 'Bundle',
      id: newId(),
      meta: {
        profile: ['https://nrces.in/ndhm/fhir/r4/StructureDefinition/ClaimBundle'],
        lastUpdated: new Date().toISOString(),
      },
      identifier: { system: `${b.url}/NamingSystem/${tenantId}/bundle`, value: `${use}-${c.number}` },
      type: 'collection',
      timestamp: new Date().toISOString(),
      entry: resources.map((resource) => ({ fullUrl: fullUrl(b, resource), resource })),
    };
  }

  private describe(s: SubmissionRow): NhcxSubmission {
    return {
      id: s.id,
      use: s.use,
      claimId: s.claimId,
      preauthorizationId: s.preauthorizationId,
      recipientCode: s.recipientCode,
      correlationId: s.correlationId,
      status: s.status,
      error: s.error,
      response: s.response ?? null,
      submittedAt: s.submittedAt.toISOString(),
      respondedAt: s.respondedAt?.toISOString() ?? null,
    };
  }

  async submissions(db: Db, tenantId: string, use: Use, id: string) {
    await this.entitlements.assertFeature(db, tenantId, 'module.insurance');
    await this.facts(db, use, id, 'insurance:view');
    const rows = await db
      .select()
      .from(nhcxSubmissions)
      .where(use === 'claim' ? eq(nhcxSubmissions.claimId, id) : eq(nhcxSubmissions.preauthorizationId, id))
      .orderBy(desc(nhcxSubmissions.submittedAt));
    return { data: rows.map((r) => this.describe(r)) };
  }

  /** Sends the bundle to the payer through the exchange; refused until the organization is onboarded. */
  async submit(db: Db, tenantId: string, use: Use, id: string) {
    await this.entitlements.assertFeature(db, tenantId, 'module.insurance');
    const c = await this.facts(db, use, id, use === 'claim' ? 'claim:manage' : 'preauth:manage');
    if (c.status === 'draft' || c.status === 'cancelled')
      throw Errors.invalidTransition(
        `Submit the ${use === 'claim' ? 'claim' : 'pre-authorization'} on the desk first.`,
      );
    const saved = await this.vault.load(db, 'nhcx');
    const base = this.vault.base('nhcx');
    if (!saved?.row.isEnabled || !base)
      throw new AppError(
        'invalid-state-transition',
        'Connect the claims exchange first (Integrations).',
        undefined,
        {
          code: 'nhcx_not_connected',
        },
      );
    const [payer] = await this.source.organizations(db, [c.payerId]);
    if (!payer?.nhcxCode) throw Errors.invalidTransition('Add the payer’s NHCX participant code first.');
    const bundle = await this.bundle(db, tenantId, use, id);
    const correlationId = randomUUID();
    const apiCallId = randomUUID();
    let status: 'submitted' | 'failed' = 'submitted';
    let error: string | null = null;
    try {
      const token = await nhcx.token(base, String(saved.settings.username), saved.secrets.password ?? '');
      const cert = await nhcx.recipientCertificate(base, token, payer.nhcxCode);
      const jwe = jweEncrypt(bundle, cert, {
        'x-hcx-sender_code': String(saved.settings.participantCode),
        'x-hcx-recipient_code': payer.nhcxCode,
        'x-hcx-api_call_id': apiCallId,
        'x-hcx-correlation_id': correlationId,
        'x-hcx-workflow_id': randomUUID(),
        'x-hcx-timestamp': new Date().toISOString(),
      });
      await nhcx.submit(
        base,
        token,
        use === 'claim' ? NHCX_PATHS.claimSubmit : NHCX_PATHS.preauthSubmit,
        jwe,
      );
    } catch (e) {
      if (!(e instanceof ProviderError) && !(e instanceof Error)) throw e;
      status = 'failed';
      error = (e as Error).message.slice(0, 300);
    }
    const [row] = await db
      .insert(nhcxSubmissions)
      .values({
        id: newId(),
        tenantId,
        use,
        claimId: use === 'claim' ? id : null,
        preauthorizationId: use === 'preauthorization' ? id : null,
        recipientCode: payer.nhcxCode,
        correlationId,
        apiCallId,
        status,
        error,
        submittedBy: actorId(),
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: use === 'claim' ? 'claim.nhcx_submitted' : 'preauth.nhcx_submitted',
      resourceType: use === 'claim' ? 'claim' : 'preauthorization',
      resourceId: id,
      branchId: c.branchId,
      changes: { status, recipient: payer.nhcxCode },
    });
    return this.describe(row!);
  }

  /** The payer's answer (ClaimResponse), encrypted to the organization's certificate. */
  async onSubmit(tenantId: string, token: string, body: { payload?: string }) {
    return this.db.tenantTransaction(tenantId, async (db) => {
      const saved = await this.vault.load(db, 'nhcx');
      if (!saved || saved.row.callbackToken !== token || !saved.row.isEnabled)
        throw Errors.notFound('Bridge');
      if (!body?.payload || !saved.secrets.privateKey) throw Errors.badRequest('No payload.');
      let header: Record<string, unknown>;
      let payload: unknown;
      try {
        ({ header, payload } = jweDecrypt(body.payload, saved.secrets.privateKey));
      } catch {
        throw Errors.badRequest('The payload could not be decrypted.');
      }
      const correlationId = String(header['x-hcx-correlation_id'] ?? '');
      const [sub] = await db
        .select()
        .from(nhcxSubmissions)
        .where(and(eq(nhcxSubmissions.correlationId, correlationId)));
      if (!sub) throw Errors.notFound('Submission');
      const entries = ((payload as { entry?: { resource?: Record<string, unknown> }[] })?.entry ?? []).map(
        (e) => e.resource ?? {},
      );
      const response =
        entries.find((r) => r.resourceType === 'ClaimResponse') ?? (payload as Record<string, unknown>);
      const totals =
        (response.total as { category?: { coding?: { code?: string }[] }; amount?: { value?: number } }[]) ??
        [];
      const benefit = totals.find((t) => t.category?.coding?.some((c) => c.code === 'benefit')) ?? totals[0];
      await db
        .update(nhcxSubmissions)
        .set({
          status: 'responded',
          respondedAt: new Date(),
          response: {
            outcome: (response.outcome as string) ?? null,
            disposition: (response.disposition as string) ?? null,
            approvedMinor:
              typeof benefit?.amount?.value === 'number' ? Math.round(benefit.amount.value * 100) : null,
            preAuthRef: (response.preAuthRef as string) ?? null,
          },
          version: sub.version + 1,
        })
        .where(eq(nhcxSubmissions.id, sub.id));
      await this.audit.record(db, {
        tenantId,
        action: sub.use === 'claim' ? 'claim.nhcx_responded' : 'preauth.nhcx_responded',
        resourceType: sub.use === 'claim' ? 'claim' : 'preauthorization',
        resourceId: (sub.claimId ?? sub.preauthorizationId)!,
        changes: { outcome: response.outcome ?? null },
      });
      return { accepted: true };
    });
  }
}
