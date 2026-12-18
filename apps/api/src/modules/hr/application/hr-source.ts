import { Injectable } from '@nestjs/common';
import { sql, SQL } from 'drizzle-orm';
import { RequestContextStore } from '../../../platform/context';
import type { Db } from '../../../platform/database';
import { SettingsService } from '../../../platform/settings';

export const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
/** The signed-in staff member (membership), for self-service. */
export const myMembershipId = () => RequestContextStore.get()?.membershipId ?? null;
export const iso = (d: Date | null) => (d ? d.toISOString() : null);
export const uniq = (ids: (string | null | undefined)[]) => [...new Set(ids.filter((x): x is string => !!x))];
const uuidList = (ids: string[]): SQL =>
  sql.join(
    ids.map((i) => sql`${i}::uuid`),
    sql`, `,
  );

/** Adds whole days to an ISO date. */
export const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
/** Every date from `from` to `to`, inclusive. */
export const datesBetween = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};
export const monthBounds = (year: number, month: number) => {
  const first = `${year}-${String(month).padStart(2, '0')}-01`;
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { first, last: addDays(first, days - 1), days };
};

export interface Member {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  status: string;
}

/** Reads of other modules' tables (branches, departments, staff users, settings, organization names). */
@Injectable()
export class HrSource {
  constructor(private readonly settings: SettingsService) {}

  async branch(db: Db, id: string): Promise<{ id: string; name: string; hospitalId: string } | null> {
    const r = await db.execute<{ id: string; name: string; hospital_id: string }>(
      sql`SELECT id, name, hospital_id FROM app.branches WHERE id = ${id}::uuid`,
    );
    const b = r.rows[0];
    return b ? { id: b.id, name: b.name, hospitalId: b.hospital_id } : null;
  }

  async branches(db: Db, ids: string[]): Promise<Map<string, string>> {
    const list = uniq(ids);
    if (!list.length) return new Map();
    const r = await db.execute<{ id: string; name: string }>(
      sql`SELECT id, name FROM app.branches WHERE id IN (${uuidList(list)})`,
    );
    return new Map(r.rows.map((b) => [b.id, b.name]));
  }

  async departments(
    db: Db,
    ids: (string | null)[],
  ): Promise<Map<string, { id: string; name: string; branchId: string }>> {
    const list = uniq(ids);
    if (!list.length) return new Map();
    const r = await db.execute<{ id: string; name: string; branch_id: string }>(
      sql`SELECT id, name, branch_id FROM app.departments WHERE id IN (${uuidList(list)})`,
    );
    return new Map(r.rows.map((d) => [d.id, { id: d.id, name: d.name, branchId: d.branch_id }]));
  }

  /** Staff users by membership: name, email and phone come from the login (HR-01). */
  async members(db: Db, ids: (string | null)[]): Promise<Map<string, Member>> {
    const list = uniq(ids);
    if (!list.length) return new Map();
    const r = await db.execute<{
      id: string;
      name: string;
      email: string;
      phone: string | null;
      status: string;
    }>(
      sql`SELECT m.id, u.name, u.email, u.phone, m.status FROM app.memberships m
            JOIN identity.users u ON u.id = m.user_id WHERE m.id IN (${uuidList(list)})`,
    );
    return new Map(r.rows.map((m) => [m.id, m]));
  }

  async timeZone(db: Db, tenantId: string, branchId: string): Promise<string> {
    return this.settings.value<string>(db, tenantId, 'general.timeZone', {
      scopeType: 'branch',
      scopeId: branchId,
    });
  }

  /** Today in the organization's time zone (m2: dates such as credential expiry are not judged in UTC). */
  async orgToday(db: Db, tenantId: string): Promise<string> {
    return this.today(db, await this.setting<string>(db, tenantId, 'general.timeZone'));
  }

  /** Branch holidays of the Phase 06 holiday master between two dates (Q-2: paid days off). */
  async holidays(db: Db, branchId: string, from: string, to: string): Promise<Set<string>> {
    const r = await db.execute<{ date: string }>(
      sql`SELECT date::text AS date FROM app.holidays
           WHERE branch_id = ${branchId}::uuid AND date BETWEEN ${from}::date AND ${to}::date`,
    );
    return new Set(r.rows.map((h) => h.date));
  }

  async today(db: Db, tz: string): Promise<string> {
    const r = await db.execute<{ today: string }>(
      sql`SELECT (now() AT TIME ZONE ${tz})::date::text AS today`,
    );
    return r.rows[0]!.today;
  }

  setting<T>(db: Db, tenantId: string, key: string, branchId?: string): Promise<T> {
    return this.settings.value<T>(
      db,
      tenantId,
      key,
      branchId
        ? { scopeType: 'branch', scopeId: branchId }
        : { scopeType: 'organization', scopeId: tenantId },
    );
  }

  /** Names and address for the payslip heading. */
  async letterhead(
    db: Db,
    branchId: string,
  ): Promise<{ organization: string; hospital: string; branch: string; address: string | null }> {
    const r = await db.execute<{
      organization: string;
      hospital: string;
      branch: string;
      address: string | null;
    }>(
      sql`SELECT o.display_name AS organization, h.name AS hospital, b.name AS branch,
                 nullif(concat_ws(', ', coalesce(b.address_line1, h.address_line1), coalesce(b.address_line2, h.address_line2),
                 coalesce(b.city, h.city), coalesce(b.state, h.state), coalesce(b.postal_code, h.postal_code)), '') AS address
            FROM app.branches b JOIN app.hospitals h ON h.id = b.hospital_id JOIN app.organizations o ON o.id = b.tenant_id
           WHERE b.id = ${branchId}::uuid`,
    );
    return r.rows[0] ?? { organization: '', hospital: '', branch: '', address: null };
  }
}
