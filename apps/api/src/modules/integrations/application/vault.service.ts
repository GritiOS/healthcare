import { Inject, Injectable } from '@nestjs/common';
import type { IntegrationCredential, IntegrationCredentialInput, IntegrationProvider } from '@hms/contracts';
import { eq } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { ENV, Env } from '../../../platform/config';
import { RequestContextStore } from '../../../platform/context';
import { FieldCipher, randomToken } from '../../../platform/crypto';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { msg91, ProviderError, razorpay, whatsapp } from '../domain/providers';
import { CredentialRow, integrationCredentials } from '../infrastructure/schema';

/** Which fields of each provider are secret (write-only, encrypted) and which are settings. */
const SECRET_FIELDS: Record<IntegrationProvider, string[]> = {
  razorpay: ['keySecret', 'webhookSecret'],
  msg91: ['authKey'],
  whatsapp_cloud: ['accessToken', 'appSecret'],
  dicomweb: ['token'],
  abdm: ['clientSecret'],
  nhcx: ['password', 'privateKey'],
};
/** Secrets a provider needs before it can be used. */
const REQUIRED: Record<IntegrationProvider, string[]> = {
  razorpay: ['keySecret', 'webhookSecret'],
  msg91: ['authKey'],
  whatsapp_cloud: ['accessToken'],
  dicomweb: [],
  abdm: ['clientSecret'],
  nhcx: ['password', 'privateKey'],
};
/** Connection tests of providers whose calls live in other modules (Phase 16D), registered at start-up. */
export type CredentialTester = (saved: Saved) => Promise<void>;
const actorId = () => RequestContextStore.get()?.actor?.id ?? null;

export interface Saved {
  row: CredentialRow;
  secrets: Record<string, string>;
  settings: Record<string, unknown>;
}

/**
 * R16-30 credentials vault. IN-10: secrets are encrypted with the data key, written but never read back through the
 * API, and never logged or audited; only the names of the saved secrets are shown.
 */
@Injectable()
export class CredentialsVault {
  private readonly cipher: FieldCipher;
  private readonly testers = new Map<IntegrationProvider, CredentialTester>();

  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.cipher = new FieldCipher(Buffer.from(env.DATA_ENCRYPTION_KEY, 'base64'));
  }

  registerTester(provider: IntegrationProvider, tester: CredentialTester): void {
    this.testers.set(provider, tester);
  }

  /** The provider's address from configuration; the image archive's address is a saved setting instead. */
  base(provider: IntegrationProvider): string {
    const url = {
      razorpay: this.env.INTEGRATION_RAZORPAY_URL,
      msg91: this.env.INTEGRATION_MSG91_URL,
      whatsapp_cloud: this.env.INTEGRATION_WHATSAPP_URL,
      abdm: this.env.INTEGRATION_ABDM_URL,
      nhcx: this.env.INTEGRATION_NHCX_URL ?? '',
      dicomweb: '',
    }[provider];
    return url.replace(/\/$/, '');
  }

  callbackUrl(row: Pick<CredentialRow, 'provider' | 'tenantId' | 'callbackToken'>): string {
    const api = this.env.API_PUBLIC_URL.replace(/\/$/, '');
    // ABDM and NHCX call the facility's bridge address; their paths are appended by the protocol.
    if (row.provider === 'abdm' || row.provider === 'nhcx')
      return `${api}/api/v1/${row.provider}-bridge/${row.tenantId}/${row.callbackToken}`;
    const path = row.provider === 'whatsapp_cloud' ? 'whatsapp' : row.provider;
    return `${api}/api/v1/integration-callbacks/${path}/${row.tenantId}/${row.callbackToken}`;
  }

  describe(row: CredentialRow): IntegrationCredential {
    return {
      provider: row.provider,
      isEnabled: row.isEnabled,
      settings: row.settings,
      secretsSaved: row.secretNames,
      lastTestedAt: row.lastTestedAt?.toISOString() ?? null,
      lastTestOk: row.lastTestOk,
      lastTestMessage: row.lastTestMessage,
      callbackUrl: this.callbackUrl(row),
      version: row.version,
    };
  }

  async list(db: Db) {
    this.access.assertOrganization('integration:manage');
    const rows = await db.select().from(integrationCredentials).orderBy(integrationCredentials.provider);
    return { data: rows.map((r) => this.describe(r)) };
  }

  /** Saves a provider's credentials; secret fields left out keep their saved value. */
  async save(db: Db, tenantId: string, input: IntegrationCredentialInput) {
    this.access.assertOrganization('integration:manage');
    const [before] = await db
      .select()
      .from(integrationCredentials)
      .where(eq(integrationCredentials.provider, input.provider))
      .for('update');
    const old = before ? (JSON.parse(this.cipher.decrypt(before.secretsEnc)) as Record<string, string>) : {};
    const secrets: Record<string, string> = { ...old };
    const settings: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input)) {
      if (k === 'provider' || k === 'isEnabled' || v === undefined) continue;
      if (SECRET_FIELDS[input.provider].includes(k)) secrets[k] = v as string;
      else settings[k] = v;
    }
    const missing = REQUIRED[input.provider].filter((k) => !secrets[k]);
    if (missing.length)
      throw Errors.validation(
        missing.map((field) => ({ field, code: 'required', message: 'Enter this secret.' })),
      );
    const values = {
      secretsEnc: this.cipher.encrypt(JSON.stringify(secrets)),
      secretNames: Object.keys(secrets).sort(),
      settings,
      isEnabled: input.isEnabled,
      updatedAt: new Date(),
      updatedBy: actorId(),
    };
    const [row] = before
      ? await db
          .update(integrationCredentials)
          .set({
            ...values,
            version: before.version + 1,
            lastTestedAt: null,
            lastTestOk: null,
            lastTestMessage: null,
          })
          .where(eq(integrationCredentials.id, before.id))
          .returning()
      : await db
          .insert(integrationCredentials)
          .values({
            id: newId(),
            tenantId,
            provider: input.provider,
            callbackToken: randomToken()
              .replace(/[^A-Za-z0-9]/g, '')
              .slice(0, 40),
            createdBy: actorId(),
            ...values,
          })
          .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'integration_credentials.saved',
      resourceType: 'integration_credentials',
      resourceId: row!.id,
      // The names of the secrets that changed, never their values (IN-10).
      changes: {
        provider: input.provider,
        isEnabled: input.isEnabled,
        secretsChanged: Object.keys(secrets).filter((k) => secrets[k] !== old[k]),
      },
    });
    return this.describe(row!);
  }

  /** The decrypted credentials, for the module's own provider calls only. */
  async load(db: Db, provider: IntegrationProvider): Promise<Saved | null> {
    const [row] = await db
      .select()
      .from(integrationCredentials)
      .where(eq(integrationCredentials.provider, provider));
    if (!row) return null;
    return { row, secrets: JSON.parse(this.cipher.decrypt(row.secretsEnc)), settings: row.settings };
  }

  /** R16-30 test connection: a harmless call with the saved credentials; the outcome is kept. */
  async test(db: Db, tenantId: string, provider: IntegrationProvider) {
    this.access.assertOrganization('integration:manage');
    const saved = await this.load(db, provider);
    if (!saved) throw Errors.notFound('Credentials');
    let ok = true;
    let message = 'Connected.';
    try {
      const s = saved.secrets;
      const tester = this.testers.get(provider);
      if (tester) await tester(saved);
      else if (provider === 'razorpay')
        await razorpay.test(this.base(provider), {
          keyId: String(saved.settings.keyId),
          keySecret: s.keySecret!,
        });
      else if (provider === 'msg91') await msg91.test(this.base(provider), s.authKey!);
      else if (provider === 'whatsapp_cloud')
        await whatsapp.test(this.base(provider), s.accessToken!, String(saved.settings.phoneNumberId));
      else throw new ProviderError('no connection test is available');
    } catch (e) {
      ok = false;
      message = `Not connected: ${e instanceof ProviderError ? e.message : 'unexpected error'}.`;
    }
    await db
      .update(integrationCredentials)
      .set({ lastTestedAt: new Date(), lastTestOk: ok, lastTestMessage: message })
      .where(eq(integrationCredentials.id, saved.row.id));
    await this.audit.record(db, {
      tenantId,
      action: 'integration_credentials.tested',
      resourceType: 'integration_credentials',
      resourceId: saved.row.id,
      changes: { provider, ok },
    });
    return { ok, message };
  }
}
