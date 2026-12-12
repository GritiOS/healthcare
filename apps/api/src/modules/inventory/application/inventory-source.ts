import { Injectable } from '@nestjs/common';
import type { MedicineRef } from '@hms/contracts';
import { sql } from 'drizzle-orm';
import { RequestContextStore } from '../../../platform/context';
import type { Db } from '../../../platform/database';
import { SettingsService } from '../../../platform/settings';

export const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
export const iso = (d: Date | null) => (d ? d.toISOString() : null);
const uuids = (ids: (string | null | undefined)[]) => {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  return { list, param: `{${list.join(',')}}` };
};

export interface MedicineInfo extends MedicineRef {
  genericName: string;
  sacHsn: string | null;
  isActive: boolean;
}

/** Read-only look-ups outside the inventory module (medicines, staff names, branch time zone). */
@Injectable()
export class InventorySource {
  constructor(private readonly settings: SettingsService) {}

  async medicines(db: Db, ids: (string | null | undefined)[]): Promise<Map<string, MedicineInfo>> {
    const { list, param } = uuids(ids);
    if (!list.length) return new Map();
    const r = await db.execute<{
      id: string;
      generic_name: string;
      brand_name: string | null;
      strength: string | null;
      dosage_form: string;
      schedule: string;
      is_active: boolean;
      sac_hsn: string | null;
    }>(sql`SELECT m.id, m.generic_name, m.brand_name, m.strength, m.dosage_form, m.schedule, m.is_active, t.sac_hsn
             FROM app.medicines m LEFT JOIN app.tax_codes t ON t.id = m.tax_code_id
            WHERE m.id = ANY(${param}::uuid[])`);
    return new Map(
      r.rows.map((m) => [
        m.id,
        {
          id: m.id,
          name: m.brand_name ? `${m.brand_name} (${m.generic_name})` : m.generic_name,
          genericName: m.generic_name,
          strength: m.strength,
          form: m.dosage_form,
          schedule: m.schedule,
          sacHsn: m.sac_hsn,
          isActive: m.is_active,
        },
      ]),
    );
  }

  /** Medicines whose generic or brand name matches, for stock search. */
  async searchMedicines(db: Db, search: string): Promise<string[]> {
    const r = await db.execute<{ id: string }>(
      sql`SELECT id FROM app.medicines
           WHERE generic_name ILIKE ${`%${search}%`} OR brand_name ILIKE ${`%${search}%`} LIMIT 500`,
    );
    return r.rows.map((x) => x.id);
  }

  async members(db: Db, ids: (string | null)[]): Promise<Map<string, string>> {
    const { list, param } = uuids(ids);
    if (!list.length) return new Map();
    const r = await db.execute<{ id: string; name: string }>(
      sql`SELECT m.id, u.name FROM app.memberships m JOIN identity.users u ON u.id = m.user_id
           WHERE m.id = ANY(${param}::uuid[])`,
    );
    return new Map(r.rows.map((x) => [x.id, x.name]));
  }

  async branch(db: Db, id: string): Promise<{ hospitalId: string; name: string } | null> {
    const r = await db.execute<{ hospital_id: string; name: string }>(
      sql`SELECT hospital_id, name FROM app.branches WHERE id = ${id}`,
    );
    const b = r.rows[0];
    return b ? { hospitalId: b.hospital_id, name: b.name } : null;
  }

  /** Letterhead of a branch, for purchase order PDFs. */
  async letterhead(db: Db, branchId: string) {
    const r = await db.execute<{
      organization: string;
      hospital: string;
      branch: string;
      gstin: string | null;
      address: string | null;
      phone: string | null;
    }>(sql`SELECT o.display_name AS organization, h.name AS hospital, b.name AS branch, h.gstin,
                  nullif(concat_ws(', ', coalesce(b.address_line1, h.address_line1), coalesce(b.address_line2, h.address_line2),
                  coalesce(b.city, h.city), coalesce(b.state, h.state), coalesce(b.postal_code, h.postal_code)), '') AS address,
                  coalesce(b.contact_phone, h.contact_phone, o.contact_phone) AS phone
             FROM app.branches b JOIN app.hospitals h ON h.id = b.hospital_id
             JOIN app.organizations o ON o.id = b.tenant_id WHERE b.id = ${branchId}`);
    return r.rows[0]!;
  }

  timeZone(db: Db, tenantId: string, branchId: string): Promise<string> {
    return this.settings.value<string>(db, tenantId, 'general.timeZone', {
      scopeType: 'branch',
      scopeId: branchId,
    });
  }

  /** The branch's business date today, and a date a number of days later. */
  async today(
    db: Db,
    tenantId: string,
    branchId: string,
    plusDays = 0,
  ): Promise<{ today: string; until: string }> {
    const tz = await this.timeZone(db, tenantId, branchId);
    const r = await db.execute<{ today: string; until: string }>(
      sql`SELECT (now() AT TIME ZONE ${tz})::date::text AS today,
                 ((now() AT TIME ZONE ${tz})::date + ${plusDays}::int)::text AS until`,
    );
    return r.rows[0]!;
  }

  setting<T>(db: Db, tenantId: string, key: string, branchId: string): Promise<T> {
    return this.settings.value<T>(db, tenantId, key, { scopeType: 'branch', scopeId: branchId });
  }
}
