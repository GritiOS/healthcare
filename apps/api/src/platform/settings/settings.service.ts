import { Inject, Injectable } from '@nestjs/common';
import { settingDefinitionByKey, SETTING_DEFINITIONS, SettingScopeType } from '@hms/contracts';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service';
import { AccessService } from '../authorization/access.service';
import { RequestContextStore } from '../context/request-context';
import type { Db } from '../database/database.service';
import { newId } from '../database/ids';
import { OutboxService } from '../events/outbox.service';
import { Errors } from '../http/app-error';
import { EffectiveSetting, OverrideRow, resolveEffective } from './resolution';
import { SCOPE_RESOLVER, ScopeChain, ScopeResolver } from '../scopes/scopes';
import { settings } from './settings.schema';

export interface SettingScope {
  scopeType: SettingScopeType;
  scopeId: string;
}

/** Typed configuration with organization → hospital → branch inheritance (BR-12). */
@Injectable()
export class SettingsService {
  constructor(
    @Inject(SCOPE_RESOLVER) private readonly scopes: ScopeResolver,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly access: AccessService,
  ) {}

  async effective(
    db: Db,
    tenantId: string,
    ref: SettingScope,
    permission?: string,
  ): Promise<EffectiveSetting[]> {
    const chain = await this.requireChain(db, tenantId, ref, permission);
    const ids = [chain.organizationId, chain.hospitalId, chain.branchId].filter((x): x is string => !!x);
    const rows = await db
      .select({
        key: settings.key,
        scopeType: settings.scopeType,
        scopeId: settings.scopeId,
        value: settings.value,
        version: settings.version,
      })
      .from(settings)
      .where(inArray(settings.scopeId, ids));
    return resolveEffective(SETTING_DEFINITIONS, rows as OverrideRow[], chain, ref);
  }

  /** Effective value of one key for use by other modules. */
  async value<T = unknown>(db: Db, tenantId: string, key: string, ref: SettingScope): Promise<T> {
    const all = await this.effective(db, tenantId, ref);
    const hit = all.find((s) => s.key === key);
    if (!hit) throw new Error(`Unknown setting ${key}`);
    return hit.value as T;
  }

  async put(
    db: Db,
    tenantId: string,
    key: string,
    ref: SettingScope,
    value: unknown,
    expectedVersion?: number,
  ) {
    const def = settingDefinitionByKey.get(key);
    if (!def) throw Errors.notFound('Setting');
    if (!def.scopes.includes(ref.scopeType)) {
      throw Errors.validation([
        {
          field: 'scopeType',
          code: 'scope_not_allowed',
          message: `${key} can only be set at: ${def.scopes.join(', ')}.`,
        },
      ]);
    }
    const parsed = def.schema.safeParse(value);
    if (!parsed.success) {
      throw Errors.validation(
        parsed.error.issues.map((i) => ({
          field: ['value', ...i.path].join('.'),
          code: i.code,
          message: i.message,
        })),
      );
    }
    await this.requireChain(db, tenantId, ref, 'settings:edit');
    const actorId = RequestContextStore.get()?.actor?.id ?? null;
    const existing = await this.findOverride(db, key, ref);

    if (!existing) {
      if (expectedVersion !== undefined) throw Errors.versionMismatch();
      const id = newId();
      await db.insert(settings).values({
        id,
        tenantId,
        scopeType: ref.scopeType,
        scopeId: ref.scopeId,
        key,
        value: parsed.data,
        createdBy: actorId,
        updatedBy: actorId,
      });
    } else {
      if (expectedVersion === undefined) throw Errors.preconditionRequired('If-Match');
      const updated = await db
        .update(settings)
        .set({
          value: parsed.data,
          version: sql`${settings.version} + 1`,
          updatedAt: new Date(),
          updatedBy: actorId,
        })
        .where(and(eq(settings.id, existing.id), eq(settings.version, expectedVersion)))
        .returning({ id: settings.id });
      if (updated.length === 0) throw Errors.versionMismatch();
    }
    await this.audit.record(db, {
      tenantId,
      action: 'setting.changed',
      resourceType: 'setting',
      resourceId: `${ref.scopeType}:${ref.scopeId}:${key}`,
      branchId: ref.scopeType === 'branch' ? ref.scopeId : undefined,
      changes: { [key]: { from: existing?.value ?? null, to: parsed.data } },
    });
    await this.outbox.add(db, {
      tenantId,
      type: 'setting.changed',
      aggregateType: 'setting',
      aggregateId: key,
      payload: { key, scopeType: ref.scopeType, scopeId: ref.scopeId },
    });
    return (await this.effective(db, tenantId, ref)).find((s) => s.key === key)!;
  }

  /** Removes an override so the value is inherited again. */
  async remove(
    db: Db,
    tenantId: string,
    key: string,
    ref: SettingScope,
    expectedVersion: number,
  ): Promise<void> {
    if (!settingDefinitionByKey.has(key)) throw Errors.notFound('Setting');
    await this.requireChain(db, tenantId, ref, 'settings:edit');
    const existing = await this.findOverride(db, key, ref);
    if (!existing) throw Errors.notFound('Setting override');
    const deleted = await db
      .delete(settings)
      .where(and(eq(settings.id, existing.id), eq(settings.version, expectedVersion)))
      .returning({ id: settings.id });
    if (deleted.length === 0) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'setting.reset',
      resourceType: 'setting',
      resourceId: `${ref.scopeType}:${ref.scopeId}:${key}`,
      branchId: ref.scopeType === 'branch' ? ref.scopeId : undefined,
      changes: { [key]: { from: existing.value, to: null } },
    });
    await this.outbox.add(db, {
      tenantId,
      type: 'setting.changed',
      aggregateType: 'setting',
      aggregateId: key,
      payload: { key, scopeType: ref.scopeType, scopeId: ref.scopeId, reset: true },
    });
  }

  private async findOverride(db: Db, key: string, ref: SettingScope) {
    const rows = await db
      .select({ id: settings.id, value: settings.value, version: settings.version })
      .from(settings)
      .where(
        and(eq(settings.key, key), eq(settings.scopeType, ref.scopeType), eq(settings.scopeId, ref.scopeId)),
      )
      .for('update');
    return rows[0];
  }

  private async requireChain(
    db: Db,
    tenantId: string,
    ref: SettingScope,
    permission?: string,
  ): Promise<ScopeChain> {
    const chain = await this.scopes.resolve(db, tenantId, ref.scopeType, ref.scopeId);
    if (!chain) throw Errors.notFound('Scope');
    if (permission) this.access.assert(permission, chain, 'Scope');
    return chain;
  }
}
