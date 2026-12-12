import { Injectable } from '@nestjs/common';
import { DOCUMENT_MAX_BYTES, type PatientDocument, type UploadDocumentInput } from '@hms/contracts';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { Errors } from '../../../platform/http';
import { SettingsService } from '../../../platform/settings';
import { FileStorage } from '../../../platform/storage';
import { UsageService } from '../../../platform/usage';
import { safeFileName, sniffContentType } from '../domain/rules';
import { patientDocuments } from '../infrastructure/schema';
import { PatientsService } from './patients.service';

type DocRow = typeof patientDocuments.$inferSelect;
const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
const GB = 1024 ** 3;

const toDocument = (d: DocRow): PatientDocument => ({
  id: d.id,
  patientId: d.patientId,
  hospitalId: d.hospitalId,
  branchId: d.branchId,
  category: d.category,
  title: d.title,
  documentDate: d.documentDate,
  fileName: d.fileName,
  contentType: d.contentType,
  sizeBytes: d.sizeBytes,
  sha256: d.sha256,
  status: d.status,
  errorReason: d.errorReason,
  encounterId: d.encounterId,
  createdBy: d.createdBy,
  createdAt: d.createdAt.toISOString(),
  updatedAt: d.updatedAt.toISOString(),
  version: d.version,
});

export interface UploadedFile {
  originalname: string;
  buffer: Buffer;
  size: number;
}

/**
 * Patient documents (PT-07, PT-12): immutable encrypted files, type checked from the bytes, counted against the
 * storage limit (warn at 90%, block new uploads at the limit), visible per `patients.historyVisibility`.
 */
@Injectable()
export class DocumentsService {
  constructor(
    private readonly patients: PatientsService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly entitlements: EntitlementService,
    private readonly usage: UsageService,
    private readonly storage: FileStorage,
  ) {}

  /** Hospitals whose documents the caller may see; null means all (PT-12). */
  private async visibleHospitals(db: Db, tenantId: string): Promise<Set<string> | null> {
    const mode = await this.settings.value<'organization' | 'hospital'>(
      db,
      tenantId,
      'patients.historyVisibility',
      {
        scopeType: 'organization',
        scopeId: tenantId,
      },
    );
    if (mode === 'organization') return null;
    const filter = await this.access.listFilter(db, 'patient:view');
    return filter.all ? null : filter.hospitalIds;
  }

  async list(db: Db, tenantId: string, patientId: string, includeErrored = false) {
    await this.patients.load(db, patientId);
    const hospitals = await this.visibleHospitals(db, tenantId);
    if (hospitals && hospitals.size === 0) return { data: [] };
    const rows = await db
      .select()
      .from(patientDocuments)
      .where(
        and(
          eq(patientDocuments.patientId, patientId),
          includeErrored ? undefined : eq(patientDocuments.status, 'active'),
          hospitals ? inArray(patientDocuments.hospitalId, [...hospitals]) : undefined,
        ),
      )
      .orderBy(desc(patientDocuments.createdAt));
    return { data: rows.map(toDocument) };
  }

  private async visible(db: Db, tenantId: string, patientId: string, documentId: string) {
    const [row] = await db
      .select()
      .from(patientDocuments)
      .where(and(eq(patientDocuments.id, documentId), eq(patientDocuments.patientId, patientId)));
    if (!row) throw Errors.notFound('Document');
    const hospitals = await this.visibleHospitals(db, tenantId);
    if (hospitals && !hospitals.has(row.hospitalId)) throw Errors.notFound('Document');
    return row;
  }

  /** Validates and checks the storage limit; returns whether the organization is past 90% of it. */
  async prepare(
    db: Db,
    tenantId: string,
    patientId: string,
    input: UploadDocumentInput,
    file?: UploadedFile,
  ) {
    await this.patients.loadActive(db, patientId);
    const chain = await this.patients.branchChain(db, input.branchId, 'patient_document:create');
    if (input.encounterId) {
      // A visit of this patient at the chosen branch (read from the visits table, owned by the OPD module).
      const r = await db.execute<{ id: string }>(
        sql`SELECT id FROM app.encounters WHERE id = ${input.encounterId} AND patient_id = ${patientId}
             AND branch_id = ${input.branchId} AND status <> 'entered_in_error'`,
      );
      if (!r.rows.length)
        throw Errors.validation([
          {
            field: 'encounterId',
            code: 'not_found',
            message: 'Visit not found for this patient and branch.',
          },
        ]);
    }
    if (!file || file.size === 0)
      throw Errors.validation([{ field: 'file', code: 'required', message: 'Choose a file to upload.' }]);
    if (file.size > DOCUMENT_MAX_BYTES)
      throw Errors.validation([{ field: 'file', code: 'too_large', message: 'Files can be at most 10 MB.' }]);
    const contentType = sniffContentType(file.buffer);
    if (!contentType)
      throw Errors.validation([
        { field: 'file', code: 'unsupported_type', message: 'Upload a PDF, JPEG, PNG or WebP file.' },
      ]);
    const limitGb = await this.entitlements.getLimit(db, tenantId, 'storage_gb');
    const used = await this.usage.counter(tenantId, 'storage_bytes', '');
    if (limitGb !== null && used + file.size > limitGb * GB)
      throw Errors.limitExceeded('storage_gb', limitGb, Math.round((used / GB) * 100) / 100);
    return {
      hospitalId: chain.hospitalId!,
      contentType,
      storageWarning: limitGb !== null && used + file.size >= limitGb * GB * 0.9,
    };
  }

  /** Stores the encrypted file outside the database transaction; the key is new and never reused. */
  async store(tenantId: string, patientId: string, file: UploadedFile) {
    const id = newId();
    const key = `tenants/${tenantId}/patients/${patientId}/${id}`;
    await this.storage.put(key, file.buffer);
    return { id, key, sha256: createHash('sha256').update(file.buffer).digest('hex') };
  }

  async record(
    db: Db,
    tenantId: string,
    patientId: string,
    input: UploadDocumentInput,
    file: UploadedFile,
    prepared: Awaited<ReturnType<DocumentsService['prepare']>>,
    stored: Awaited<ReturnType<DocumentsService['store']>>,
  ): Promise<PatientDocument> {
    await this.patients.loadActive(db, patientId);
    const actor = actorId();
    const [row] = await db
      .insert(patientDocuments)
      .values({
        id: stored.id,
        tenantId,
        patientId,
        hospitalId: prepared.hospitalId,
        branchId: input.branchId,
        category: input.category,
        title: input.title,
        documentDate: input.documentDate ?? null,
        encounterId: input.encounterId ?? null,
        fileName: safeFileName(file.originalname, prepared.contentType),
        contentType: prepared.contentType,
        sizeBytes: file.size,
        sha256: stored.sha256,
        storageKey: stored.key,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'patient.document_uploaded',
      resourceType: 'patient',
      resourceId: patientId,
      branchId: input.branchId,
      changes: { documentId: stored.id, category: input.category, sizeBytes: file.size },
    });
    return { ...toDocument(row!), storageWarning: prepared.storageWarning };
  }

  async countUsage(tenantId: string, bytes: number) {
    await this.usage.increment(tenantId, 'storage_bytes', bytes, { monthly: false });
  }

  /** Download: audited as PHI access (PT-11). */
  async open(db: Db, tenantId: string, patientId: string, documentId: string) {
    const row = await this.visible(db, tenantId, patientId, documentId);
    await this.audit.record(db, {
      tenantId,
      action: 'patient.document_viewed',
      resourceType: 'patient',
      resourceId: patientId,
      branchId: row.branchId,
      changes: { documentId },
    });
    return row;
  }

  read(row: DocRow) {
    return this.storage.get(row.storageKey);
  }

  /** Uploader, or a holder of `patient:merge` (administrator) at the document's branch. */
  async enteredInError(db: Db, tenantId: string, patientId: string, documentId: string, reason: string) {
    const row = await this.visible(db, tenantId, patientId, documentId);
    if (row.status === 'entered_in_error') throw Errors.invalidTransition('Already marked entered in error.');
    const chain = await this.access.chain(db, 'branch', row.branchId);
    const own = row.createdBy !== null && row.createdBy === actorId();
    if (!own && !(chain && this.access.covers('patient:merge', chain))) throw Errors.permissionDenied();
    const [after] = await db
      .update(patientDocuments)
      .set({
        status: 'entered_in_error',
        errorReason: reason,
        version: sql`${patientDocuments.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(eq(patientDocuments.id, documentId))
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'patient.document_entered_in_error',
      resourceType: 'patient',
      resourceId: patientId,
      branchId: row.branchId,
      reason,
      changes: { documentId },
    });
    return toDocument(after!);
  }
}
