import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Db } from '../../../platform/database';
import type { IssuerSnapshot } from '../infrastructure/schema';

export interface ServiceInfo {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  taxCode: string | null;
  taxRateBp: number;
  sacHsn: string | null;
}

/**
 * Read-only look-ups of data owned by other modules (masters, organization, patients), in the tenant's
 * transaction so Row-Level Security applies.
 */
@Injectable()
export class BillingSource {
  async service(db: Db, id: string): Promise<ServiceInfo | null> {
    const r = await db.execute<{
      id: string;
      code: string;
      name: string;
      is_active: boolean;
      tax_code: string | null;
      rate_bp: number | null;
      sac_hsn: string | null;
    }>(sql`SELECT s.id, s.code, s.name, s.is_active, t.code AS tax_code, t.rate_bp, t.sac_hsn
             FROM app.services s LEFT JOIN app.tax_codes t ON t.id = s.tax_code_id WHERE s.id = ${id}`);
    const s = r.rows[0];
    return s
      ? {
          id: s.id,
          code: s.code,
          name: s.name,
          isActive: s.is_active,
          taxCode: s.tax_code,
          taxRateBp: s.rate_bp ?? 0,
          sacHsn: s.sac_hsn,
        }
      : null;
  }

  async serviceCodes(db: Db, ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{ id: string; code: string }>(
      sql`SELECT id, code FROM app.services WHERE id = ANY(${`{${ids.join(',')}}`}::uuid[])`,
    );
    return new Map(r.rows.map((x) => [x.id, x.code]));
  }

  async patient(
    db: Db,
    id: string,
  ): Promise<{ name: string; uhid: string; categoryId: string | null } | null> {
    const r = await db.execute<{ name: string; uhid: string; category_id: string | null }>(
      sql`SELECT name, uhid, category_id FROM app.patients WHERE id = ${id}`,
    );
    const p = r.rows[0];
    return p ? { name: p.name, uhid: p.uhid, categoryId: p.category_id } : null;
  }

  /**
   * Patient category whose tariffs price a visit's charges (R15-2, R15-4): the price list of the payer the visit is
   * billed to, otherwise the patient's own category.
   */
  async pricingCategory(
    db: Db,
    encounterId: string,
    patientCategoryId: string | null,
  ): Promise<string | null> {
    const r = await db.execute<{ price_category_id: string | null }>(
      sql`SELECT p.price_category_id FROM app.encounters e
            JOIN app.patient_coverages c ON c.id = e.payer_coverage_id
            JOIN app.payers p ON p.id = c.payer_id
           WHERE e.id = ${encounterId}`,
    );
    return r.rows[0]?.price_category_id ?? patientCategoryId;
  }

  /**
   * Cap on the payer share of a new bill (R15-6): the approved total of the visit's pre-authorizations for the
   * coverage less the payer share of its earlier bills. Null when no pre-authorization was submitted.
   */
  async payerCap(
    db: Db,
    encounterId: string,
    coverageId: string,
  ): Promise<{ approvedMinor: number; billedMinor: number; availableMinor: number } | null> {
    const r = await db.execute<{ n: string; approved: string; billed: string }>(
      sql`SELECT (SELECT count(*) FROM app.preauthorizations
                   WHERE encounter_id = ${encounterId} AND coverage_id = ${coverageId}
                     AND status NOT IN ('draft', 'cancelled')) AS n,
                 (SELECT coalesce(sum(approved_minor), 0) FROM app.preauthorizations
                   WHERE encounter_id = ${encounterId} AND coverage_id = ${coverageId}
                     AND status <> 'cancelled') AS approved,
                 (SELECT coalesce(sum(payer_minor - credited_payer_minor), 0) FROM app.bills
                   WHERE encounter_id = ${encounterId} AND payer_coverage_id = ${coverageId}
                     AND status <> 'cancelled') AS billed`,
    );
    const x = r.rows[0]!;
    if (Number(x.n) === 0) return null;
    const approvedMinor = Number(x.approved);
    const billedMinor = Number(x.billed);
    return { approvedMinor, billedMinor, availableMinor: Math.max(0, approvedMinor - billedMinor) };
  }

  async issuer(db: Db, branchId: string): Promise<IssuerSnapshot> {
    const r = await db.execute<{
      organization: string;
      hospital: string;
      legal_name: string | null;
      gstin: string | null;
      address: string | null;
      phone: string | null;
      branch: string;
    }>(sql`SELECT o.display_name AS organization, h.name AS hospital, coalesce(h.legal_entity_name, o.legal_name) AS legal_name,
                  h.gstin, nullif(concat_ws(', ', coalesce(b.address_line1, h.address_line1), coalesce(b.address_line2, h.address_line2),
                  coalesce(b.city, h.city), coalesce(b.state, h.state), coalesce(b.postal_code, h.postal_code)), '') AS address,
                  coalesce(b.contact_phone, h.contact_phone, o.contact_phone) AS phone, b.name AS branch
             FROM app.branches b JOIN app.hospitals h ON h.id = b.hospital_id
             JOIN app.organizations o ON o.id = b.tenant_id WHERE b.id = ${branchId}`);
    const x = r.rows[0]!;
    return {
      organization: x.organization,
      hospital: x.hospital,
      legalName: x.legal_name,
      gstin: x.gstin,
      address: x.address,
      phone: x.phone,
      branch: x.branch,
    };
  }

  async encounterNumbers(db: Db, ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{ id: string; number: string }>(
      sql`SELECT id, number FROM app.encounters WHERE id = ANY(${`{${ids.join(',')}}`}::uuid[])`,
    );
    return new Map(r.rows.map((x) => [x.id, x.number]));
  }

  /** Display names of memberships (staff), for refs. */
  async members(db: Db, ids: (string | null)[]): Promise<Map<string, string>> {
    const list = [...new Set(ids.filter((x): x is string => !!x))];
    if (!list.length) return new Map();
    const r = await db.execute<{ id: string; name: string }>(
      sql`SELECT m.id, u.name FROM app.memberships m JOIN identity.users u ON u.id = m.user_id
           WHERE m.id = ANY(${`{${list.join(',')}}`}::uuid[])`,
    );
    return new Map(r.rows.map((x) => [x.id, x.name]));
  }

  /** Categories of services, for revenue-share rules. */
  async serviceCategories(db: Db, ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{ id: string; category_id: string }>(
      sql`SELECT id, category_id FROM app.services WHERE id = ANY(${`{${ids.join(',')}}`}::uuid[])`,
    );
    return new Map(r.rows.map((x) => [x.id, x.category_id]));
  }

  async serviceRefs(db: Db, ids: string[]): Promise<Map<string, { code: string; name: string }>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{ id: string; code: string; name: string }>(
      sql`SELECT id, code, name FROM app.services WHERE id = ANY(${`{${ids.join(',')}}`}::uuid[])`,
    );
    return new Map(r.rows.map((x) => [x.id, { code: x.code, name: x.name }]));
  }

  async categoryNames(db: Db, ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{ id: string; name: string }>(
      sql`SELECT id, name FROM app.service_categories WHERE id = ANY(${`{${ids.join(',')}}`}::uuid[])`,
    );
    return new Map(r.rows.map((x) => [x.id, x.name]));
  }

  /** A patient's coverage (Phase 07), for the payer share (R13-7). */
  async coverage(
    db: Db,
    id: string,
  ): Promise<{
    patientId: string;
    payerName: string;
    active: boolean;
    validOn: (d: string) => boolean;
  } | null> {
    const r = await db.execute<{
      patient_id: string;
      payer_name: string;
      is_active: boolean;
      valid_from: string | null;
      valid_to: string | null;
    }>(
      sql`SELECT patient_id, payer_name, is_active, valid_from::text, valid_to::text FROM app.patient_coverages WHERE id = ${id}`,
    );
    const c = r.rows[0];
    if (!c) return null;
    return {
      patientId: c.patient_id,
      payerName: c.payer_name,
      active: c.is_active,
      validOn: (d) => (!c.valid_from || c.valid_from <= d) && (!c.valid_to || c.valid_to >= d),
    };
  }

  /** Whether a membership is an active member that can be credited with services (doctor attribution). */
  async isMember(db: Db, id: string): Promise<boolean> {
    const r = await db.execute(sql`SELECT 1 FROM app.memberships WHERE id = ${id} AND status = 'active'`);
    return r.rows.length > 0;
  }

  /** Batch numbers and expiry dates of stock batches (Phase 13B), for pharmacy bill lines. */
  async batchRefs(
    db: Db,
    ids: (string | null)[],
  ): Promise<Map<string, { id: string; batchNo: string; expiryDate: string }>> {
    const list = [...new Set(ids.filter((x): x is string => !!x))];
    if (!list.length) return new Map();
    const r = await db.execute<{ id: string; batch_no: string; expiry_date: string }>(
      sql`SELECT id, batch_no, expiry_date::text FROM app.stock_batches WHERE id = ANY(${`{${list.join(',')}}`}::uuid[])`,
    );
    return new Map(r.rows.map((x) => [x.id, { id: x.id, batchNo: x.batch_no, expiryDate: x.expiry_date }]));
  }

  async encounterRefs(db: Db, ids: (string | null)[]): Promise<Map<string, string>> {
    return this.encounterNumbers(db, [...new Set(ids.filter((x): x is string => !!x))]);
  }
}
