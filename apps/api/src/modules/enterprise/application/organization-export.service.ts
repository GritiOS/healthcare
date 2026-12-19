import { Injectable } from '@nestjs/common';
import type { OrganizationExport } from '@hms/contracts';
import { desc, eq, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { FileStorage } from '../../../platform/storage';
import { csv, zip, ZipEntry } from '../domain/zip';
import { OrganizationExportRow, organizationExports } from '../infrastructure/schema';

const HOURS = 24;
type Row = Record<string, string | number | boolean | null>;
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

const README = `Organization data export

Files (UTF-8 CSV; money in rupees with two decimals):
- patients.csv  registered patients, merged and archived records included
- visits.csv    visits (OPD, direct, inpatient, emergency)
- documents.csv the index of clinical documents (number, kind, visit, author, status); not their content
- bills.csv     issued and cancelled bills with their balances
- payments.csv  payments received, voided ones included

The link to this file stops working ${HOURS} hours after the export was made.
`;

/**
 * R16-24: an owner exports the organization's data as CSV files in a ZIP, audited; the file is kept encrypted and can
 * be downloaded for 24 hours (also during the D-10 read-only window).
 */
@Injectable()
export class OrganizationExportService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly storage: FileStorage,
  ) {}

  private describe(r: OrganizationExportRow): OrganizationExport {
    return {
      id: r.id,
      fileName: r.fileName,
      sizeBytes: r.sizeBytes,
      counts: r.counts,
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      expired: r.expiresAt.getTime() <= Date.now(),
    };
  }

  async list(db: Db) {
    this.access.assertOrganization('organization:export');
    const rows = await db
      .select()
      .from(organizationExports)
      .orderBy(desc(organizationExports.createdAt))
      .limit(20);
    return { data: rows.map((r) => this.describe(r)) };
  }

  async create(db: Db, tenantId: string) {
    this.access.assertOrganization('organization:export');
    const q = async (query: ReturnType<typeof sql>) => (await db.execute<Row>(query)).rows;
    const money = (v: unknown) => (Number(v ?? 0) / 100).toFixed(2);
    const patients = await q(sql`
      SELECT p.uhid, p.name, p.sex, p.birth_date::text AS birth_date, p.mobile, b.name AS branch, p.status,
             m.uhid AS merged_into, p.created_at, p.archived_at, p.legal_hold_at IS NOT NULL AS legal_hold
        FROM app.patients p JOIN app.branches b ON b.id = p.registration_branch_id
        LEFT JOIN app.patients m ON m.id = p.merged_into_id ORDER BY p.created_at, p.uhid`);
    const visits = await q(sql`
      SELECT e.number, e.type, e.service_date::text AS service_date, p.uhid, b.name AS branch, d.name AS department,
             u.name AS doctor, e.status
        FROM app.encounters e JOIN app.patients p ON p.id = e.patient_id JOIN app.branches b ON b.id = e.branch_id
        LEFT JOIN app.departments d ON d.id = e.department_id
        LEFT JOIN app.memberships dm ON dm.id = e.doctor_membership_id LEFT JOIN identity.users u ON u.id = dm.user_id
       ORDER BY e.service_date, e.number`);
    const documents = await q(sql`
      SELECT c.document_number, c.kind, c.title, c.version_no, e.number AS visit, p.uhid, u.name AS author,
             c.status, c.recorded_at, c.signed_at
        FROM app.clinical_documents c JOIN app.encounters e ON e.id = c.encounter_id
        JOIN app.patients p ON p.id = c.patient_id
        LEFT JOIN app.memberships am ON am.id = c.author_membership_id LEFT JOIN identity.users u ON u.id = am.user_id
       WHERE c.status <> 'draft' ORDER BY c.recorded_at, c.id`);
    const bills = await q(sql`
      SELECT b.number, b.kind, b.issued_at, b.patient_uhid AS uhid, b.patient_name AS patient, br.name AS branch,
             b.total_minor, b.paid_minor, b.credited_minor, b.refunded_minor, b.payer_name, b.payer_minor, b.status
        FROM app.bills b JOIN app.branches br ON br.id = b.branch_id
       WHERE b.issued_at IS NOT NULL ORDER BY b.issued_at, b.number`);
    const payments = await q(sql`
      SELECT y.receipt_number, y.received_at, b.number AS bill, p.uhid, y.amount_minor, y.mode, y.reference, y.status
        FROM app.payments y LEFT JOIN app.bills b ON b.id = y.bill_id LEFT JOIN app.patients p ON p.id = y.patient_id
       ORDER BY y.received_at, y.receipt_number`);
    const entries: ZipEntry[] = [
      { name: 'README.txt', data: Buffer.from(README, 'utf8') },
      {
        name: 'patients.csv',
        data: csv(
          [
            'UHID',
            'Name',
            'Sex',
            'Birth date',
            'Mobile',
            'Registered at branch',
            'Status',
            'Merged into',
            'Registered',
            'Archived',
            'Legal hold',
          ],
          patients.map((r) => [
            r.uhid,
            r.name,
            r.sex,
            r.birth_date,
            r.mobile,
            r.branch,
            r.status,
            r.merged_into,
            iso(r.created_at),
            iso(r.archived_at),
            !!r.legal_hold,
          ]),
        ),
      },
      {
        name: 'visits.csv',
        data: csv(
          ['Visit', 'Type', 'Date', 'UHID', 'Branch', 'Department', 'Doctor', 'Status'],
          visits.map((r) => [
            r.number,
            r.type,
            r.service_date,
            r.uhid,
            r.branch,
            r.department,
            r.doctor,
            r.status,
          ]),
        ),
      },
      {
        name: 'documents.csv',
        data: csv(
          ['Number', 'Kind', 'Title', 'Version', 'Visit', 'UHID', 'Author', 'Status', 'Recorded', 'Signed'],
          documents.map((r) => [
            r.document_number,
            r.kind,
            r.title,
            r.version_no,
            r.visit,
            r.uhid,
            r.author,
            r.status,
            iso(r.recorded_at),
            iso(r.signed_at),
          ]),
        ),
      },
      {
        name: 'bills.csv',
        data: csv(
          [
            'Bill',
            'Kind',
            'Issued',
            'UHID',
            'Patient',
            'Branch',
            'Total',
            'Paid',
            'Credited',
            'Refunded',
            'Payer',
            'Payer share',
            'Status',
          ],
          bills.map((r) => [
            r.number,
            r.kind,
            iso(r.issued_at),
            r.uhid,
            r.patient,
            r.branch,
            money(r.total_minor),
            money(r.paid_minor),
            money(r.credited_minor),
            money(r.refunded_minor),
            r.payer_name,
            money(r.payer_minor),
            r.status,
          ]),
        ),
      },
      {
        name: 'payments.csv',
        data: csv(
          ['Receipt', 'Received', 'Bill', 'UHID', 'Amount', 'Mode', 'Reference', 'Status'],
          payments.map((r) => [
            r.receipt_number,
            iso(r.received_at),
            r.bill,
            r.uhid,
            money(r.amount_minor),
            r.mode,
            r.reference,
            r.status,
          ]),
        ),
      },
    ];
    const id = newId();
    const archive = zip(entries);
    const day = new Date().toISOString().slice(0, 10);
    const fileKey = `tenants/${tenantId}/exports/${id}`;
    await this.storage.put(fileKey, archive);
    const counts = {
      patients: patients.length,
      visits: visits.length,
      documents: documents.length,
      bills: bills.length,
      payments: payments.length,
    };
    const [row] = await db
      .insert(organizationExports)
      .values({
        id,
        tenantId,
        fileKey,
        fileName: `organization-export-${day}.zip`,
        sizeBytes: archive.length,
        counts,
        requestedBy: RequestContextStore.get()?.actor?.id ?? null,
        expiresAt: new Date(Date.now() + HOURS * 3_600_000),
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'organization.exported',
      resourceType: 'organization_export',
      resourceId: id,
      changes: { counts, sizeBytes: archive.length },
    });
    return this.describe(row!);
  }

  async file(db: Db, tenantId: string, id: string) {
    this.access.assertOrganization('organization:export');
    const [row] = await db.select().from(organizationExports).where(eq(organizationExports.id, id));
    if (!row) throw Errors.notFound('Export');
    if (row.expiresAt.getTime() <= Date.now())
      throw Errors.invalidTransition('This export has expired. Make a new one.');
    await this.audit.record(db, {
      tenantId,
      action: 'organization_export.downloaded',
      resourceType: 'organization_export',
      resourceId: id,
    });
    return { bytes: await this.storage.get(row.fileKey), fileName: row.fileName };
  }
}
