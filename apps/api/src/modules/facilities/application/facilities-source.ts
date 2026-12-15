import { Injectable } from '@nestjs/common';
import { sql, SQL } from 'drizzle-orm';
import { RequestContextStore } from '../../../platform/context';
import type { Db } from '../../../platform/database';
import { SettingsService } from '../../../platform/settings';

export const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
export const iso = (d: Date | null) => (d ? d.toISOString() : null);
export const uniq = (ids: (string | null | undefined)[]) => [...new Set(ids.filter((x): x is string => !!x))];
const uuidList = (ids: string[]): SQL =>
  sql.join(
    ids.map((i) => sql`${i}::uuid`),
    sql`, `,
  );

export interface Place {
  id: string;
  name: string;
  branchId: string;
  departmentId: string | null;
}

/** Reads of other modules' tables (branches, places, vendors, staff, patients, visits, services, charges). */
@Injectable()
export class FacilitiesSource {
  constructor(private readonly settings: SettingsService) {}

  async branch(db: Db, id: string): Promise<{ hospitalId: string } | null> {
    const r = await db.execute<{ hospital_id: string }>(
      sql`SELECT hospital_id FROM app.branches WHERE id = ${id}::uuid`,
    );
    return r.rows[0] ? { hospitalId: r.rows[0].hospital_id } : null;
  }

  /** The branch's business date today, and `plusDays` later. */
  async today(db: Db, tenantId: string, branchId: string, plusDays = 0) {
    const tz = await this.settings.value<string>(db, tenantId, 'general.timeZone', {
      scopeType: 'branch',
      scopeId: branchId,
    });
    const r = await db.execute<{ today: string; until: string; tz: string }>(
      sql`SELECT (now() AT TIME ZONE ${tz})::date::text AS today,
                 ((now() AT TIME ZONE ${tz})::date + ${plusDays}::int)::text AS until, ${tz}::text AS tz`,
    );
    return r.rows[0]!;
  }

  private async places(db: Db, table: 'departments' | 'wards' | 'theatres', ids: (string | null)[]) {
    const list = uniq(ids);
    const out = new Map<string, Place & { isActive: boolean }>();
    if (!list.length) return out;
    const dept = table === 'wards' ? sql`department_id` : table === 'departments' ? sql`id` : sql`NULL::uuid`;
    const r = await db.execute<{
      id: string;
      name: string;
      branch_id: string;
      department_id: string | null;
      is_active: boolean;
    }>(
      sql`SELECT id, name, branch_id, ${dept} AS department_id, is_active
            FROM app.${sql.raw(table)} WHERE id IN (${uuidList(list)})`,
    );
    for (const p of r.rows)
      out.set(p.id, {
        id: p.id,
        name: p.name,
        branchId: p.branch_id,
        departmentId: p.department_id,
        isActive: p.is_active,
      });
    return out;
  }

  departments(db: Db, ids: (string | null)[]) {
    return this.places(db, 'departments', ids);
  }
  wards(db: Db, ids: (string | null)[]) {
    return this.places(db, 'wards', ids);
  }
  theatres(db: Db, ids: (string | null)[]) {
    return this.places(db, 'theatres', ids);
  }

  async vendors(db: Db, ids: (string | null)[]) {
    const list = uniq(ids);
    const out = new Map<string, { id: string; name: string; isActive: boolean }>();
    if (!list.length) return out;
    const r = await db.execute<{ id: string; name: string; is_active: boolean }>(
      sql`SELECT id, name, is_active FROM app.vendors WHERE id IN (${uuidList(list)})`,
    );
    for (const v of r.rows) out.set(v.id, { id: v.id, name: v.name, isActive: v.is_active });
    return out;
  }

  async members(db: Db, ids: (string | null)[]) {
    const list = uniq(ids);
    const out = new Map<string, { id: string; name: string; active: boolean }>();
    if (!list.length) return out;
    const r = await db.execute<{ id: string; name: string; status: string }>(
      sql`SELECT m.id, u.name, m.status FROM app.memberships m
            JOIN identity.users u ON u.id = m.user_id WHERE m.id IN (${uuidList(list)})`,
    );
    for (const m of r.rows) out.set(m.id, { id: m.id, name: m.name, active: m.status === 'active' });
    return out;
  }

  async beds(db: Db, ids: (string | null)[]) {
    const list = uniq(ids);
    const out = new Map<string, { id: string; code: string; wardId: string; status: string }>();
    if (!list.length) return out;
    const r = await db.execute<{ id: string; code: string; ward_id: string; status: string }>(
      sql`SELECT id, code, ward_id, status FROM app.beds WHERE id IN (${uuidList(list)})`,
    );
    for (const b of r.rows) out.set(b.id, { id: b.id, code: b.code, wardId: b.ward_id, status: b.status });
    return out;
  }

  async patients(db: Db, ids: (string | null)[]) {
    const list = uniq(ids);
    const out = new Map<string, { id: string; name: string; uhid: string }>();
    if (!list.length) return out;
    const r = await db.execute<{ id: string; name: string; uhid: string }>(
      sql`SELECT id, name, uhid FROM app.patients WHERE id IN (${uuidList(list)})`,
    );
    for (const p of r.rows) out.set(p.id, p);
    return out;
  }

  async encounters(db: Db, ids: (string | null)[]) {
    const list = uniq(ids);
    const out = new Map<
      string,
      { id: string; number: string; status: string; hospitalId: string; branchId: string; patientId: string }
    >();
    if (!list.length) return out;
    const r = await db.execute<{
      id: string;
      number: string;
      status: string;
      hospital_id: string;
      branch_id: string;
      patient_id: string;
    }>(
      sql`SELECT id, number, status, hospital_id, branch_id, patient_id FROM app.encounters
           WHERE id IN (${uuidList(list)})`,
    );
    for (const e of r.rows)
      out.set(e.id, {
        id: e.id,
        number: e.number,
        status: e.status,
        hospitalId: e.hospital_id,
        branchId: e.branch_id,
        patientId: e.patient_id,
      });
    return out;
  }

  async services(db: Db, ids: (string | null)[]) {
    const list = uniq(ids);
    const out = new Map<string, { id: string; code: string; name: string; isActive: boolean }>();
    if (!list.length) return out;
    const r = await db.execute<{ id: string; code: string; name: string; is_active: boolean }>(
      sql`SELECT id, code, name, is_active FROM app.services WHERE id IN (${uuidList(list)})`,
    );
    for (const s of r.rows) out.set(s.id, { id: s.id, code: s.code, name: s.name, isActive: s.is_active });
    return out;
  }

  async charges(db: Db, ids: (string | null)[]) {
    const list = uniq(ids);
    const out = new Map<string, { id: string; amountMinor: number }>();
    if (!list.length) return out;
    const r = await db.execute<{ id: string; amount_minor: string | number }>(
      sql`SELECT id, amount_minor + tax_minor AS amount_minor FROM app.charges WHERE id IN (${uuidList(list)})`,
    );
    for (const c of r.rows) out.set(c.id, { id: c.id, amountMinor: Number(c.amount_minor) });
    return out;
  }
}
