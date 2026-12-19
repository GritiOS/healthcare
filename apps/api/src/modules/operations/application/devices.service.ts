import { createHash, randomBytes } from 'node:crypto';
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import type { BiometricDevice } from '@hms/contracts';
import { and, eq, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { safeEqual } from '../../../platform/crypto';
import { DatabaseService, Db, newId } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { Errors, RateLimitService } from '../../../platform/http';
import { SettingsService } from '../../../platform/settings';
import { biometricDevices, type DeviceRow } from '../infrastructure/schema';

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
const hash = (key: string) => createHash('sha256').update(key).digest('hex');
const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
const randomPrefix = () => [...randomBytes(12)].map((b) => alphabet[b % alphabet.length]).join('');
/** Punches more than this far in the future are refused (device clocks drift). */
const FUTURE_SKEW_MS = 10 * 60_000;

/**
 * R16-52 biometric devices: registered per branch with their own key (shown once, kept as a hash); devices push
 * punches, which become attendance in the same way as the import (first in, last out of the day in the branch's
 * time zone). OP-02: a punch of someone not employed on that day, or unknown at the branch, is refused and logged.
 */
@Injectable()
export class DevicesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  private describe(d: DeviceRow, branches: Map<string, string>): BiometricDevice {
    return {
      id: d.id,
      branch: { id: d.branchId, name: branches.get(d.branchId) ?? '' },
      code: d.code,
      name: d.name,
      keyPrefix: d.keyPrefix,
      isActive: d.isActive,
      lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
      createdAt: d.createdAt.toISOString(),
    };
  }

  private async branchNames(db: Db) {
    const r = await db.execute<{ id: string; name: string }>(sql`SELECT id::text, name FROM app.branches`);
    return new Map(r.rows.map((b) => [b.id, b.name]));
  }

  async list(db: Db, tenantId: string) {
    this.access.assertOrganization('biometric_device:manage');
    const rows = await this.db.platformTransaction((p) =>
      p
        .select()
        .from(biometricDevices)
        .where(eq(biometricDevices.tenantId, tenantId))
        .orderBy(biometricDevices.code),
    );
    const names = await this.branchNames(db);
    return { data: rows.map((d) => this.describe(d, names)) };
  }

  async create(db: Db, tenantId: string, input: { branchId: string; code: string; name: string }) {
    this.access.assertOrganization('biometric_device:manage');
    const names = await this.branchNames(db);
    if (!names.has(input.branchId)) throw Errors.notFound('Branch');
    const prefix = randomPrefix();
    const key = `hmsdev_${prefix}_${randomBytes(32).toString('base64url')}`;
    let row: DeviceRow;
    try {
      [row] = (await this.db.platformTransaction((p) =>
        p
          .insert(biometricDevices)
          .values({
            id: newId(),
            tenantId,
            branchId: input.branchId,
            code: input.code,
            name: input.name,
            keyPrefix: prefix,
            keyHash: hash(key),
            createdBy: actorId(),
          })
          .returning(),
      )) as [DeviceRow];
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw Errors.conflict('A device with this code exists.');
      throw e;
    }
    await this.audit.record(db, {
      tenantId,
      action: 'biometric_device.registered',
      resourceType: 'biometric_device',
      resourceId: row.id,
      branchId: input.branchId,
      changes: { code: input.code, keyPrefix: prefix },
    });
    return { ...this.describe(row, names), key };
  }

  async setActive(db: Db, tenantId: string, id: string, isActive: boolean) {
    this.access.assertOrganization('biometric_device:manage');
    const [row] = await this.db.platformTransaction((p) =>
      p
        .update(biometricDevices)
        .set({ isActive, updatedAt: new Date(), version: sql`${biometricDevices.version} + 1` })
        .where(and(eq(biometricDevices.id, id), eq(biometricDevices.tenantId, tenantId)))
        .returning(),
    );
    if (!row) throw Errors.notFound('Device');
    await this.audit.record(db, {
      tenantId,
      action: isActive ? 'biometric_device.activated' : 'biometric_device.deactivated',
      resourceType: 'biometric_device',
      resourceId: id,
      branchId: row.branchId,
    });
    return this.describe(row, await this.branchNames(db));
  }

  async punchLog(db: Db, tenantId: string, id: string) {
    this.access.assertOrganization('biometric_device:manage');
    const r = await db.execute<Record<string, unknown>>(
      sql`SELECT id::text, employee_number, punched_at, work_date::text, outcome, reason, received_at
            FROM app.biometric_punches WHERE device_id = ${id}::uuid ORDER BY received_at DESC, punched_at DESC LIMIT 200`,
    );
    return {
      data: r.rows.map((p) => ({
        id: String(p.id),
        employee: String(p.employee_number),
        punchedAt: new Date(p.punched_at as string).toISOString(),
        workDate: (p.work_date as string | null) ?? null,
        outcome: p.outcome as 'accepted' | 'refused' | 'duplicate',
        reason: (p.reason as string | null) ?? null,
        receivedAt: new Date(p.received_at as string).toISOString(),
      })),
    };
  }

  async authenticate(key: string): Promise<DeviceRow | null> {
    const m = /^hmsdev_([a-z0-9]{12})_[A-Za-z0-9_-]{20,}$/.exec(key);
    if (!m) return null;
    const [row] = await this.db.platformTransaction((p) =>
      p.select().from(biometricDevices).where(eq(biometricDevices.keyPrefix, m[1]!)),
    );
    if (!row || !safeEqual(row.keyHash, hash(key)) || !row.isActive) return null;
    return row;
  }

  /** Punches from a device: each logged; accepted ones written to attendance as first in, last out per day. */
  async punches(device: DeviceRow, punches: { employee: string; at: string }[]) {
    const tenantId = device.tenantId;
    await this.db.platformTransaction((p) =>
      p.update(biometricDevices).set({ lastSeenAt: new Date() }).where(eq(biometricDevices.id, device.id)),
    );
    return this.db.tenantTransaction(tenantId, async (db) => {
      const tz = await this.settings.value<string>(db, tenantId, 'general.timeZone', {
        scopeType: 'branch',
        scopeId: device.branchId,
      });
      const numbers = [...new Set(punches.map((x) => x.employee.toLowerCase()))];
      const people = (
        await db.execute<{ id: string; number: string; joined_on: string; left_on: string | null }>(
          sql`SELECT id::text, number, joined_on::text, left_on::text FROM app.employees
               WHERE branch_id = ${device.branchId}::uuid AND lower(number) = ANY(${`{${numbers.map((x) => `"${x.replace(/"/g, '')}"`).join(',')}}`}::text[])`,
        )
      ).rows;
      const byNumber = new Map(people.map((x) => [x.number.toLowerCase(), x]));
      const localDate = (at: Date) =>
        new Intl.DateTimeFormat('en-CA', {
          timeZone: tz,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(at);
      const refused: { employee: string; at: string; reason: string }[] = [];
      let accepted = 0;
      let duplicates = 0;
      const days = new Set<string>();
      for (const x of punches) {
        const at = new Date(x.at);
        const e = byNumber.get(x.employee.toLowerCase());
        const date = localDate(at);
        const reason = !e
          ? 'No employee with this number at the device’s branch.'
          : at.getTime() > Date.now() + FUTURE_SKEW_MS
            ? 'The punch is in the future (check the device clock).'
            : date < e.joined_on || (e.left_on && date > e.left_on)
              ? `${e.number} is not employed on ${date}.`
              : null;
        if (!reason) {
          const dup = await db.execute(
            sql`SELECT 1 FROM app.biometric_punches WHERE employee_id = ${e!.id}::uuid AND punched_at = ${at.toISOString()}::timestamptz
                 AND outcome = 'accepted' LIMIT 1`,
          );
          if (dup.rows.length) {
            duplicates++;
            continue;
          }
        }
        await db.execute(
          sql`INSERT INTO app.biometric_punches (id, tenant_id, device_id, employee_number, employee_id, punched_at, work_date, outcome, reason)
              VALUES (${newId()}, ${tenantId}, ${device.id}, ${x.employee}, ${reason ? null : e!.id}, ${at.toISOString()}::timestamptz,
                      ${reason ? null : date}, ${reason ? 'refused' : 'accepted'}, ${reason})`,
        );
        if (reason) refused.push({ employee: x.employee, at: x.at, reason });
        else {
          accepted++;
          days.add(`${e!.id}|${date}`);
        }
      }
      // First in, last out of the day from every accepted punch so far; a day marked by hand as leave, holiday or
      // weekly off is left as it is.
      let written = 0;
      for (const key of days) {
        const [employeeId, date] = key.split('|') as [string, string];
        const span = (
          await db.execute<{ first: Date; last: Date; n: number }>(
            sql`SELECT min(punched_at) AS first, max(punched_at) AS last, count(*)::int AS n FROM app.biometric_punches
                 WHERE employee_id = ${employeeId}::uuid AND work_date = ${date}::date AND outcome = 'accepted'`,
          )
        ).rows[0]!;
        const [existing] = (
          await db.execute<{ id: string; status: string; source: string }>(
            sql`SELECT id::text, status, source FROM app.attendance WHERE employee_id = ${employeeId}::uuid AND work_date = ${date}::date`,
          )
        ).rows;
        if (existing && existing.source === 'manual' && !['present', 'half_day'].includes(existing.status))
          continue;
        const out = Number(span.n) > 1 ? new Date(span.last).toISOString() : null;
        if (existing)
          await db.execute(
            sql`UPDATE app.attendance SET status = CASE WHEN status = 'half_day' THEN status ELSE 'present' END,
                       in_at = ${new Date(span.first).toISOString()}::timestamptz, out_at = ${out}::timestamptz,
                       source = 'device', updated_at = now(), version = version + 1
                 WHERE id = ${existing.id}::uuid`,
          );
        else
          await db.execute(
            sql`INSERT INTO app.attendance (id, tenant_id, employee_id, work_date, status, in_at, out_at, source)
                VALUES (${newId()}, ${tenantId}, ${employeeId}::uuid, ${date}::date, 'present',
                        ${new Date(span.first).toISOString()}::timestamptz, ${out}::timestamptz, 'device')`,
          );
        written++;
      }
      await this.audit.record(db, {
        tenantId,
        action: 'biometric_device.punches_received',
        resourceType: 'biometric_device',
        resourceId: device.id,
        branchId: device.branchId,
        changes: { accepted, refused: refused.length, duplicates, days: written },
      });
      return { accepted, duplicates, refused, days: written };
    });
  }
}

/** Authenticates `/api/device/v1` requests by the device's key; 120 requests a minute per device. */
@Injectable()
export class DeviceGuard implements CanActivate {
  constructor(
    private readonly devices: DevicesService,
    private readonly rateLimit: RateLimitService,
    private readonly db: DatabaseService,
    private readonly entitlements: EntitlementService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request & { device?: DeviceRow }>();
    const key = /^Bearer (\S+)$/.exec(req.header('authorization') ?? '')?.[1];
    const device = key ? await this.devices.authenticate(key) : null;
    if (!device) throw Errors.unauthenticated();
    await this.db.tenantTransaction(device.tenantId, (db) =>
      this.entitlements.assertFeature(db, device.tenantId, 'module.hr'),
    );
    await this.rateLimit.consume(`device:${device.id}`, 120, 60);
    const context = RequestContextStore.require();
    context.realm = 'tenant';
    context.tenantId = device.tenantId;
    context.actor = { type: 'system', id: null, label: `Device ${device.code}` };
    req.device = device;
    return true;
  }
}
