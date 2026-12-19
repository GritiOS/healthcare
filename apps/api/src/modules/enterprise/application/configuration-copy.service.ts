import { Injectable } from '@nestjs/common';
import type { ConfigCopyInput, ConfigCopyPreview, ConfigPart } from '@hms/contracts';
import { sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { SettingsService } from '../../../platform/settings';
import { configurationCopies } from '../infrastructure/schema';

type Action = 'add' | 'change' | 'same';
interface Item {
  key: string;
  label: string;
  action: Action;
  apply: () => Promise<void>;
}
type Row = Record<string, string | number | boolean | null>;
const WEEKDAYS = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
/** JSON with sorted keys, to compare setting values. */
const stable = (v: unknown): string =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? `{${Object.keys(v)
        .sort()
        .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
        .join(',')}}`
    : JSON.stringify(v);
const hm = (t: unknown) => String(t).slice(0, 5);

/**
 * R16-21: settings, tariffs, departments, opening hours, holidays and shifts copied from one hospital or branch to
 * another of the organization. A preview shows what would be added, changed or left as it is; the copy is logged.
 * Services, templates, leave types and pay components are organization-wide already and need no copy.
 */
@Injectable()
export class ConfigurationCopyService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
  ) {}

  private async check(db: Db, input: ConfigCopyInput) {
    for (const [field, id] of [
      ['sourceId', input.sourceId],
      ['targetId', input.targetId],
    ] as const) {
      const chain = await this.access.chain(db, input.sourceType, id);
      if (!chain)
        throw Errors.validation([
          { field, code: 'not_found', message: `The ${input.sourceType} was not found.` },
        ]);
      this.access.assert(
        'configuration:copy',
        chain,
        input.sourceType === 'hospital' ? 'Hospital' : 'Branch',
      );
    }
  }

  private async plan(db: Db, tenantId: string, input: ConfigCopyInput): Promise<Map<ConfigPart, Item[]>> {
    const { sourceType: type, sourceId: from, targetId: to } = input;
    const rows = async (q: ReturnType<typeof sql>) => (await db.execute<Row>(q)).rows;
    const plans = new Map<ConfigPart, Item[]>();
    for (const part of input.parts) {
      const items: Item[] = [];
      if (part === 'settings') {
        const read = (id: string) =>
          rows(
            sql`SELECT key, value FROM app.settings WHERE scope_type = ${type} AND scope_id = ${id}::uuid ORDER BY key`,
          );
        const target = new Map((await read(to)).map((r) => [String(r.key), stable(r.value)]));
        for (const r of await read(from)) {
          const key = String(r.key);
          const action: Action = !target.has(key)
            ? 'add'
            : target.get(key) === stable(r.value)
              ? 'same'
              : 'change';
          items.push({
            key,
            label: key,
            action,
            apply: async () => {
              await this.settings.put(db, tenantId, key, { scopeType: type, scopeId: to }, r.value);
            },
          });
        }
      }
      if (part === 'tariffs') {
        const read = (id: string) =>
          rows(sql`SELECT t.service_id::text AS service_id, t.patient_category_id::text AS category_id, t.amount_minor,
                          s.name AS service, c.name AS category
                     FROM app.tariffs t JOIN app.services s ON s.id = t.service_id
                     LEFT JOIN app.patient_categories c ON c.id = t.patient_category_id
                    WHERE t.scope_type = ${type} AND t.scope_id = ${id}::uuid
                      AND t.effective_from <= now() AND (t.effective_to IS NULL OR t.effective_to > now())
                    ORDER BY s.name, c.name NULLS FIRST`);
        const keyOf = (r: Row) => `${r.service_id}:${r.category_id ?? ''}`;
        const target = new Map((await read(to)).map((r) => [keyOf(r), Number(r.amount_minor)]));
        for (const r of await read(from)) {
          const amount = Number(r.amount_minor);
          const action: Action = !target.has(keyOf(r))
            ? 'add'
            : target.get(keyOf(r)) === amount
              ? 'same'
              : 'change';
          const category = r.category_id
            ? sql`patient_category_id = ${r.category_id}::uuid`
            : sql`patient_category_id IS NULL`;
          const series = sql`service_id = ${r.service_id}::uuid AND scope_type = ${type} AND scope_id = ${to}::uuid AND ${category}`;
          items.push({
            key: keyOf(r),
            label: `${r.service}${r.category ? ` (${r.category})` : ''}: ₹${(amount / 100).toFixed(2)}`,
            action,
            // As a new tariff does (MD-03): the current one ends now and the copy starts now.
            apply: async () => {
              await db.execute(sql`UPDATE app.tariffs SET effective_to = now()
                                    WHERE ${series} AND effective_from <= now() AND (effective_to IS NULL OR effective_to > now())`);
              await db.execute(sql`
                INSERT INTO app.tariffs (id, tenant_id, service_id, scope_type, scope_id, patient_category_id, amount_minor,
                                         effective_from, effective_to, created_by)
                SELECT ${newId()}::uuid, ${tenantId}::uuid, ${r.service_id}::uuid, ${type}, ${to}::uuid,
                       ${r.category_id}::uuid, ${amount}, now(),
                       (SELECT min(effective_from) FROM app.tariffs WHERE ${series} AND effective_from > now()),
                       ${actorId()}::uuid`);
            },
          });
        }
      }
      if (part === 'departments') {
        const read = (id: string) =>
          rows(
            sql`SELECT code, name, is_active FROM app.departments WHERE branch_id = ${id}::uuid ORDER BY code`,
          );
        const target = new Map((await read(to)).map((r) => [String(r.code), r]));
        for (const r of await read(from)) {
          const t = target.get(String(r.code));
          const action: Action = !t
            ? 'add'
            : t.name === r.name && t.is_active === r.is_active
              ? 'same'
              : 'change';
          items.push({
            key: String(r.code),
            label: `${r.code} ${r.name}`,
            action,
            apply: async () => {
              if (action === 'add')
                await db.execute(sql`INSERT INTO app.departments (id, tenant_id, branch_id, code, name, is_active, created_by, updated_by)
                                     VALUES (${newId()}::uuid, ${tenantId}::uuid, ${to}::uuid, ${r.code}, ${r.name}, ${r.is_active},
                                             ${actorId()}::uuid, ${actorId()}::uuid)`);
              else
                await db.execute(sql`UPDATE app.departments SET name = ${r.name}, is_active = ${r.is_active}, updated_at = now(),
                                            updated_by = ${actorId()}::uuid, version = version + 1
                                      WHERE branch_id = ${to}::uuid AND code = ${r.code}`);
            },
          });
        }
      }
      if (part === 'hours') {
        const read = (id: string) =>
          rows(sql`SELECT weekday, opens_at::text AS opens_at, closes_at::text AS closes_at FROM app.branch_hours
                    WHERE branch_id = ${id}::uuid ORDER BY weekday, opens_at`);
        const source = await read(from);
        const text = (rs: Row[]) =>
          rs.map((r) => `${r.weekday} ${hm(r.opens_at)}-${hm(r.closes_at)}`).join(', ');
        const target = await read(to);
        if (source.length)
          items.push({
            key: 'hours',
            label: source
              .map((r) => `${WEEKDAYS[Number(r.weekday)]} ${hm(r.opens_at)}–${hm(r.closes_at)}`)
              .join('; '),
            action: !target.length ? 'add' : text(target) === text(source) ? 'same' : 'change',
            apply: async () => {
              await db.execute(sql`DELETE FROM app.branch_hours WHERE branch_id = ${to}::uuid`);
              for (const r of source)
                await db.execute(sql`INSERT INTO app.branch_hours (id, tenant_id, branch_id, weekday, opens_at, closes_at, created_by)
                                     VALUES (${newId()}::uuid, ${tenantId}::uuid, ${to}::uuid, ${r.weekday}, ${r.opens_at}::time,
                                             ${r.closes_at}::time, ${actorId()}::uuid)`);
            },
          });
      }
      if (part === 'holidays') {
        const read = (id: string) =>
          rows(sql`SELECT date::text AS date, name FROM app.holidays
                    WHERE branch_id = ${id}::uuid AND date >= current_date ORDER BY date`);
        const target = new Map((await read(to)).map((r) => [String(r.date), String(r.name)]));
        for (const r of await read(from)) {
          const date = String(r.date);
          const action: Action = !target.has(date) ? 'add' : target.get(date) === r.name ? 'same' : 'change';
          items.push({
            key: date,
            label: `${date} ${r.name}`,
            action,
            apply: async () => {
              await db.execute(
                sql`DELETE FROM app.holidays WHERE branch_id = ${to}::uuid AND date = ${date}::date`,
              );
              await db.execute(sql`INSERT INTO app.holidays (id, tenant_id, branch_id, date, name, created_by)
                                   VALUES (${newId()}::uuid, ${tenantId}::uuid, ${to}::uuid, ${date}::date, ${r.name}, ${actorId()}::uuid)`);
            },
          });
        }
      }
      if (part === 'shifts') {
        const read = (id: string) =>
          rows(sql`SELECT code, name, starts_at::text AS starts_at, ends_at::text AS ends_at, late_grace_minutes, is_active
                     FROM app.shifts WHERE branch_id = ${id}::uuid ORDER BY code`);
        const same = (a: Row, b: Row) =>
          a.name === b.name &&
          a.starts_at === b.starts_at &&
          a.ends_at === b.ends_at &&
          Number(a.late_grace_minutes) === Number(b.late_grace_minutes) &&
          a.is_active === b.is_active;
        const target = new Map((await read(to)).map((r) => [String(r.code).toUpperCase(), r]));
        for (const r of await read(from)) {
          const t = target.get(String(r.code).toUpperCase());
          const action: Action = !t ? 'add' : same(t, r) ? 'same' : 'change';
          items.push({
            key: String(r.code),
            label: `${r.code} ${r.name} ${hm(r.starts_at)}–${hm(r.ends_at)}`,
            action,
            apply: async () => {
              if (action === 'add')
                await db.execute(sql`INSERT INTO app.shifts (id, tenant_id, branch_id, code, name, starts_at, ends_at,
                                                             late_grace_minutes, is_active, created_by, updated_by)
                                     VALUES (${newId()}::uuid, ${tenantId}::uuid, ${to}::uuid, ${r.code}, ${r.name}, ${r.starts_at}::time,
                                             ${r.ends_at}::time, ${r.late_grace_minutes}, ${r.is_active}, ${actorId()}::uuid, ${actorId()}::uuid)`);
              else
                await db.execute(sql`UPDATE app.shifts SET name = ${r.name}, starts_at = ${r.starts_at}::time, ends_at = ${r.ends_at}::time,
                                            late_grace_minutes = ${r.late_grace_minutes}, is_active = ${r.is_active},
                                            updated_at = now(), updated_by = ${actorId()}::uuid, version = version + 1
                                      WHERE branch_id = ${to}::uuid AND upper(code) = upper(${r.code})`);
            },
          });
        }
      }
      plans.set(part, items);
    }
    return plans;
  }

  private summary(plans: Map<ConfigPart, Item[]>): ConfigCopyPreview {
    return {
      parts: [...plans].map(([part, items]) => ({
        part,
        add: items.filter((i) => i.action === 'add').length,
        change: items.filter((i) => i.action === 'change').length,
        same: items.filter((i) => i.action === 'same').length,
        items: items.map(({ key, label, action }) => ({ key, label, action })),
      })),
    };
  }

  async preview(db: Db, tenantId: string, input: ConfigCopyInput) {
    await this.check(db, input);
    return this.summary(await this.plan(db, tenantId, input));
  }

  async copy(db: Db, tenantId: string, input: ConfigCopyInput) {
    await this.check(db, input);
    const plans = await this.plan(db, tenantId, input);
    for (const items of plans.values())
      for (const item of items) if (item.action !== 'same') await item.apply();
    const preview = this.summary(plans);
    const summary = Object.fromEntries(
      preview.parts.map((p) => [p.part, { add: p.add, change: p.change, same: p.same }]),
    );
    const [row] = await db
      .insert(configurationCopies)
      .values({
        id: newId(),
        tenantId,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        targetId: input.targetId,
        parts: input.parts,
        summary,
        copiedBy: actorId(),
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'configuration.copied',
      resourceType: input.sourceType,
      resourceId: input.targetId,
      changes: { from: input.sourceId, summary },
    });
    return { ...preview, copy: (await this.list(db, sql`c.id = ${row!.id}::uuid`)).data[0]! };
  }

  /** The latest copies of the organization. */
  async list(db: Db, where = sql`true`) {
    const r = await db.execute<{
      id: string;
      source_type: 'hospital' | 'branch';
      source_id: string;
      source: string;
      target_id: string;
      target: string;
      parts: string[];
      summary: Record<string, { add: number; change: number; same: number }>;
      copied_by: string | null;
      copier: string | null;
      copied_at: Date;
    }>(sql`
      SELECT c.id::text, c.source_type, c.source_id::text, coalesce(hs.name, bs.name, '') AS source, c.target_id::text,
             coalesce(ht.name, bt.name, '') AS target, c.parts, c.summary, c.copied_by::text, u.name AS copier, c.copied_at
        FROM app.configuration_copies c
        LEFT JOIN app.hospitals hs ON c.source_type = 'hospital' AND hs.id = c.source_id
        LEFT JOIN app.branches bs ON c.source_type = 'branch' AND bs.id = c.source_id
        LEFT JOIN app.hospitals ht ON c.source_type = 'hospital' AND ht.id = c.target_id
        LEFT JOIN app.branches bt ON c.source_type = 'branch' AND bt.id = c.target_id
        LEFT JOIN app.memberships m ON m.id = c.copied_by LEFT JOIN identity.users u ON u.id = m.user_id
       WHERE ${where} ORDER BY c.copied_at DESC, c.id DESC LIMIT 50`);
    return {
      data: r.rows.map((x) => ({
        id: x.id,
        sourceType: x.source_type,
        source: { id: x.source_id, name: x.source },
        target: { id: x.target_id, name: x.target },
        parts: x.parts as ConfigPart[],
        summary: x.summary,
        copiedBy: { id: x.copied_by ?? '', name: x.copier ?? '' },
        copiedAt: new Date(x.copied_at).toISOString(),
      })),
    };
  }
}
