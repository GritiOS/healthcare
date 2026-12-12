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
}
