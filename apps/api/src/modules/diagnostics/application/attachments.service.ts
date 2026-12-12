import { Injectable } from '@nestjs/common';
import type { OrderAttachment } from '@hms/contracts';
import { sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { DocumentsService, UploadedFile } from '../../patients';
import { OrdersService } from '../../orders';
import { orderAttachments } from '../infrastructure/schema';

/**
 * Files on orders (R12-10, AT-01): external reports, images and scanned films are patient documents (immutable,
 * type-checked, counted against storage) linked to the order. Allowed without the laboratory or radiology module
 * (the Starter add-on attaches external reports, R12-9).
 */
@Injectable()
export class AttachmentsService {
  constructor(
    private readonly orders: OrdersService,
    private readonly documents: DocumentsService,
    private readonly audit: AuditService,
  ) {}

  /** Step 1 (in a transaction): checks access, the file and the storage limit. */
  async prepare(db: Db, tenantId: string, orderId: string, title: string, file?: UploadedFile) {
    const order = await this.orders.load(db, orderId);
    if (order.serviceKind === 'procedure') throw Errors.notFound('Order');
    await this.orders.visit(db, order.encounterId, 'order:view');
    if (order.status === 'cancelled') throw Errors.invalidTransition('The order is cancelled.');
    const input = {
      branchId: order.branchId,
      category: order.serviceKind === 'lab' ? ('lab_report' as const) : ('imaging' as const),
      title,
      encounterId: order.encounterId,
    };
    const prepared = await this.documents.prepare(db, tenantId, order.patientId, input, file);
    return { order, input, prepared };
  }

  /** Step 3 (in a transaction, after the file is stored): records the document and links it to the order. */
  async record(
    db: Db,
    tenantId: string,
    p: Awaited<ReturnType<AttachmentsService['prepare']>>,
    file: UploadedFile,
    stored: Awaited<ReturnType<DocumentsService['store']>>,
  ): Promise<OrderAttachment> {
    const doc = await this.documents.record(
      db,
      tenantId,
      p.order.patientId,
      p.input,
      file,
      p.prepared,
      stored,
    );
    const id = newId();
    await db.insert(orderAttachments).values({
      id,
      tenantId,
      orderId: p.order.id,
      patientId: p.order.patientId,
      documentId: doc.id,
      createdBy: RequestContextStore.get()?.actor?.id ?? null,
    });
    await this.audit.record(db, {
      tenantId,
      action: 'service_order.attachment_added',
      resourceType: 'service_order',
      resourceId: p.order.id,
      branchId: p.order.branchId,
      changes: { number: p.order.number, documentId: doc.id },
    });
    return {
      id,
      documentId: doc.id,
      patientId: doc.patientId,
      title: doc.title,
      category: doc.category,
      fileName: doc.fileName,
      contentType: doc.contentType,
      sizeBytes: doc.sizeBytes,
      status: doc.status,
      createdAt: doc.createdAt,
    };
  }

  store(tenantId: string, patientId: string, file: UploadedFile) {
    return this.documents.store(tenantId, patientId, file);
  }

  countUsage(tenantId: string, bytes: number) {
    return this.documents.countUsage(tenantId, bytes);
  }

  async list(db: Db, orderId: string) {
    const order = await this.orders.load(db, orderId);
    await this.orders.visit(db, order.encounterId, 'order:view');
    const r = await db.execute<{
      id: string;
      document_id: string;
      patient_id: string;
      title: string;
      category: string;
      file_name: string;
      content_type: string;
      size_bytes: number;
      status: string;
      created_at: Date;
    }>(sql`SELECT a.id, a.document_id, d.patient_id, d.title, d.category, d.file_name, d.content_type, d.size_bytes,
                  d.status, d.created_at
             FROM app.order_attachments a JOIN app.patient_documents d ON d.id = a.document_id
            WHERE a.order_id = ${orderId}::uuid ORDER BY d.created_at`);
    return {
      data: r.rows.map((x) => ({
        id: x.id,
        documentId: x.document_id,
        patientId: x.patient_id,
        title: x.title,
        category: x.category,
        fileName: x.file_name,
        contentType: x.content_type,
        sizeBytes: Number(x.size_bytes),
        status: x.status,
        createdAt: new Date(x.created_at).toISOString(),
      })),
    };
  }
}
