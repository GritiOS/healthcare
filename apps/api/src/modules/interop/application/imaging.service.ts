import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import type { ImagingStudy } from '@hms/contracts';
import { sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { ENV, Env } from '../../../platform/config';
import { Db } from '../../../platform/database';
import { AppError, Errors } from '../../../platform/http';
import { ProcessingService } from '../../diagnostics';
import { CredentialsVault, isPrivateAddress, ProviderError, type Saved } from '../../integrations';
import { dicomweb } from '../domain/gateways';

/**
 * R16-43 image archives: the organization's DICOMweb archive (QIDO-RS) is searched by the radiology order's
 * accession number (its order number); the study found is linked to the order and opened in the archive's viewer,
 * which takes the place of the free image link of Phase 12.
 */
@Injectable()
export class ImagingService implements OnModuleInit {
  constructor(
    private readonly vault: CredentialsVault,
    private readonly processing: ProcessingService,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    this.vault.registerTester('dicomweb', async (saved) => {
      await this.assertPublic(String(saved.settings.baseUrl));
      await dicomweb.test(String(saved.settings.baseUrl), saved.secrets.token);
    });
  }

  /** The archive must be an https address on the internet, unless the environment allows otherwise (local, test). */
  private async assertPublic(url: string): Promise<void> {
    if (this.env.WEBHOOKS_ALLOW_PRIVATE) return;
    const u = new URL(url);
    if (u.protocol !== 'https:') throw new ProviderError('the archive needs an https address');
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const addresses = isIP(host)
      ? [host]
      : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
    if (!addresses.length) throw new ProviderError('the archive address does not resolve');
    if (addresses.some(isPrivateAddress))
      throw new ProviderError('the archive is on a private or local address');
  }

  private viewer(saved: Saved | null, uid: string | null): string | null {
    if (!saved?.row.isEnabled || !uid) return null;
    return String(saved.settings.viewerUrl)
      .replace('{study}', encodeURIComponent(uid))
      .replace('%7Bstudy%7D', encodeURIComponent(uid));
  }

  private async studyOf(db: Db, orderId: string) {
    const r = await db.execute<{ study_instance_uid: string | null; study_linked_at: Date | null }>(
      sql`SELECT study_instance_uid, study_linked_at FROM app.service_orders WHERE id = ${orderId}::uuid`,
    );
    return r.rows[0] ?? { study_instance_uid: null, study_linked_at: null };
  }

  async study(db: Db, orderId: string): Promise<ImagingStudy> {
    const { row } = await this.processing.order(db, orderId, 'order:view', 'radiology');
    const s = await this.studyOf(db, orderId);
    const saved = await this.vault.load(db, 'dicomweb');
    return {
      orderId,
      accessionNumber: row.number,
      studyInstanceUid: s.study_instance_uid,
      linkedAt: s.study_linked_at ? new Date(s.study_linked_at).toISOString() : null,
      viewerUrl: this.viewer(saved, s.study_instance_uid),
      archiveConnected: !!saved?.row.isEnabled,
    };
  }

  /** Finds the order's study in the archive by accession number and links it. */
  async link(db: Db, tenantId: string, orderId: string): Promise<ImagingStudy> {
    const { row } = await this.processing.order(db, orderId, 'radiology:perform', 'radiology');
    await this.processing.assertModule(db, tenantId, 'radiology');
    const saved = await this.vault.load(db, 'dicomweb');
    if (!saved?.row.isEnabled)
      throw new AppError(
        'invalid-state-transition',
        'Connect the image archive first (Integrations).',
        undefined,
        {
          code: 'archive_not_connected',
        },
      );
    let uid: string | null;
    try {
      await this.assertPublic(String(saved.settings.baseUrl));
      uid = await dicomweb.findStudy(String(saved.settings.baseUrl), saved.secrets.token, row.number);
    } catch (e) {
      if (e instanceof ProviderError)
        throw Errors.invalidTransition(`The image archive did not answer: ${e.message}.`);
      throw e;
    }
    if (!uid || !/^[0-9]+(\.[0-9]+)*$/.test(uid))
      throw Errors.invalidTransition(`The archive has no study with accession number ${row.number} yet.`);
    await db.execute(
      sql`UPDATE app.service_orders SET study_instance_uid = ${uid}, study_linked_at = now() WHERE id = ${orderId}::uuid`,
    );
    await this.audit.record(db, {
      tenantId,
      action: 'imaging.study_linked',
      resourceType: 'service_order',
      resourceId: orderId,
      branchId: row.branchId,
      changes: { number: row.number, studyInstanceUid: uid },
    });
    return this.study(db, orderId);
  }
}
