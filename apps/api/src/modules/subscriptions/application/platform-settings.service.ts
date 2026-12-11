import { Injectable } from '@nestjs/common';
import { PLATFORM_SETTING_SCHEMAS } from '@hms/contracts';
import { and, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AuditService } from '../../../platform/audit';
import { DatabaseService, Db } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { platformSettings } from '../infrastructure/schema';

type Key = keyof typeof PLATFORM_SETTING_SCHEMAS;
type Value<K extends Key> = z.infer<(typeof PLATFORM_SETTING_SCHEMAS)[K]>;

/** Platform billing settings (trial plan and length, issuer details, payment instructions, due and exit periods). */
@Injectable()
export class PlatformSettingsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  async get<K extends Key>(key: K, db?: Db): Promise<Value<K>> {
    const read = async (tx: Db) =>
      (await tx.select().from(platformSettings).where(eq(platformSettings.key, key)))[0];
    const row = db ? await read(db) : await this.db.platformTransaction(read);
    if (!row) throw new Error(`Platform setting ${key} missing`);
    return PLATFORM_SETTING_SCHEMAS[key].parse(row.value) as Value<K>;
  }

  async all() {
    const rows = await this.db.platformTransaction((db) => db.select().from(platformSettings));
    return rows.map((r) => ({ key: r.key, value: r.value, version: r.version }));
  }

  async put(key: Key, value: unknown, expectedVersion: number) {
    const parsed = PLATFORM_SETTING_SCHEMAS[key].safeParse(value);
    if (!parsed.success) {
      throw Errors.validation(
        parsed.error.issues.map((i) => ({
          field: ['value', ...i.path].join('.'),
          code: i.code,
          message: i.message,
        })),
      );
    }
    return this.db.platformTransaction(async (db) => {
      const [row] = await db
        .update(platformSettings)
        .set({ value: parsed.data, updatedAt: new Date(), version: sql`${platformSettings.version} + 1` })
        .where(and(eq(platformSettings.key, key), eq(platformSettings.version, expectedVersion)))
        .returning();
      if (!row) throw Errors.versionMismatch();
      await this.audit.record(db, {
        tenantId: null,
        action: 'platform_setting.changed',
        resourceType: 'platform_setting',
        resourceId: key,
        changes: { [key]: parsed.data },
      });
      return { key: row.key, value: row.value, version: row.version };
    });
  }
}
