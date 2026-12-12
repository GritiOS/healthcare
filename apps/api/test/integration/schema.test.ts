import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { lintTenantSchema } from '../../src/platform/database/schema-lint';
import { auditEvents } from '../../src/platform/audit';
import { outboxEvents } from '../../src/platform/events';
import { settings } from '../../src/platform/settings/settings.schema';
import { branches, hospitals, organizations } from '../../src/modules/organization/infrastructure/schema';
import { tenants } from '../../src/modules/tenants/infrastructure/schema';
import { serviceOrders } from '../../src/modules/orders/infrastructure/schema';
import {
  investigationDefinitions,
  investigationResults,
  labSpecimenOrders,
  labSpecimens,
  modalities,
  orderAttachments,
  resultAcknowledgements,
} from '../../src/modules/diagnostics/infrastructure/schema';
import { withAdmin } from '../helpers/app';

describe('AC-05 schema lint (spike S-02)', () => {
  it('the migrated schema has no tenant-isolation violations', async () => {
    const violations = await withAdmin((c) => lintTenantSchema(c));
    expect(violations).toEqual([]);
  });

  it('detects a deliberately non-compliant table', async () => {
    const violations = await withAdmin(async (c) => {
      await c.query('BEGIN');
      try {
        await c.query(
          'CREATE TABLE app.lint_bad (id uuid PRIMARY KEY, hospital_id uuid REFERENCES app.hospitals (id))',
        );
        return await lintTenantSchema(c);
      } finally {
        await c.query('ROLLBACK');
      }
    });
    const rules = violations.filter((v) => v.table === 'app.lint_bad').map((v) => v.rule);
    expect(rules).toEqual(
      expect.arrayContaining([
        'tenant-column',
        'rls-enabled',
        'rls-forced',
        'rls-policy',
        'tenant-foreign-key',
      ]),
    );
  });
});

describe('Drizzle definitions match the migrated schema (no drift)', () => {
  const tables: PgTable[] = [
    organizations,
    hospitals,
    branches,
    settings,
    auditEvents,
    outboxEvents,
    tenants,
    serviceOrders,
    investigationDefinitions,
    modalities,
    labSpecimens,
    labSpecimenOrders,
    investigationResults,
    resultAcknowledgements,
    orderAttachments,
  ];
  it.each(tables.map((tbl) => [getTableConfig(tbl).schema + '.' + getTableConfig(tbl).name, tbl] as const))(
    '%s',
    async (_name, tbl) => {
      const cfg = getTableConfig(tbl);
      const { rows } = await withAdmin((c) =>
        c.query<{ column_name: string; is_nullable: string }>(
          'SELECT column_name, is_nullable FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2',
          [cfg.schema, cfg.name],
        ),
      );
      const db = new Map(rows.map((r) => [r.column_name, r.is_nullable === 'NO']));
      for (const col of cfg.columns) {
        expect(db.has(col.name), `${cfg.name}.${col.name} exists`).toBe(true);
        expect(db.get(col.name), `${cfg.name}.${col.name} nullability`).toBe(col.notNull || col.primary);
      }
    },
  );
});
