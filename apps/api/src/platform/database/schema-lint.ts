import type { ClientBase } from 'pg';

export interface LintViolation {
  table: string;
  rule: string;
  detail: string;
}

/** Tables allowed to have a nullable tenant_id (platform-level rows invisible to tenants). */
const NULLABLE_TENANT = new Set(['audit.events']);

/**
 * Tenant-isolation schema lint (spike S-02, DATABASE_DESIGN.md §4). Every table in the tenant schemas must have
 * `tenant_id`, RLS enabled and forced with at least one policy, and foreign keys between tenant tables must
 * include `tenant_id` so a row can never reference another tenant's row.
 */
export async function lintTenantSchema(
  client: ClientBase,
  schemas = ['app', 'audit'],
): Promise<LintViolation[]> {
  const violations: LintViolation[] = [];
  const { rows: tables } = await client.query<{
    table: string;
    rls: boolean;
    force: boolean;
    policies: number;
    tenant_col: boolean;
    tenant_notnull: boolean;
  }>(
    `SELECT n.nspname || '.' || c.relname AS table, c.relrowsecurity AS rls, c.relforcerowsecurity AS force,
            (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies,
            EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped) AS tenant_col,
            EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND a.attnotnull) AS tenant_notnull
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = ANY($1) AND c.relkind IN ('r', 'p') AND NOT c.relispartition`,
    [schemas],
  );
  for (const t of tables) {
    if (!t.tenant_col)
      violations.push({ table: t.table, rule: 'tenant-column', detail: 'missing tenant_id' });
    else if (!t.tenant_notnull && !NULLABLE_TENANT.has(t.table))
      violations.push({ table: t.table, rule: 'tenant-not-null', detail: 'tenant_id must be NOT NULL' });
    if (!t.rls)
      violations.push({ table: t.table, rule: 'rls-enabled', detail: 'row level security not enabled' });
    if (!t.force)
      violations.push({ table: t.table, rule: 'rls-forced', detail: 'row level security not forced' });
    if (t.policies === 0)
      violations.push({ table: t.table, rule: 'rls-policy', detail: 'no policy defined' });
  }

  const { rows: fks } = await client.query<{
    table: string;
    name: string;
    cols: string[];
    ref: string;
    ref_cols: string[];
  }>(
    `SELECT cn.nspname || '.' || c.relname AS table, con.conname AS name,
            array(SELECT a.attname::text FROM unnest(con.conkey) k JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k) AS cols,
            rn.nspname || '.' || r.relname AS ref,
            array(SELECT a.attname::text FROM unnest(con.confkey) k JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k) AS ref_cols
     FROM pg_constraint con
     JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace cn ON cn.oid = c.relnamespace
     JOIN pg_class r ON r.oid = con.confrelid JOIN pg_namespace rn ON rn.oid = r.relnamespace
     WHERE con.contype = 'f' AND cn.nspname = ANY($1) AND NOT c.relispartition`,
    [schemas],
  );
  for (const fk of fks) {
    const toOrganization =
      fk.ref === 'app.organizations' && fk.cols.length === 1 && fk.cols[0] === 'tenant_id';
    // References to global (non-tenant) tables such as identity.users cannot carry tenant_id.
    const toGlobal = !schemas.includes(fk.ref.split('.')[0]!);
    const tenantScoped = fk.cols.includes('tenant_id') && fk.ref_cols.includes('tenant_id');
    if (!toOrganization && !tenantScoped && !toGlobal) {
      violations.push({
        table: fk.table,
        rule: 'tenant-foreign-key',
        detail: `${fk.name} → ${fk.ref} does not include tenant_id`,
      });
    }
  }

  const { rows: roles } = await client.query<{ rolname: string; rolbypassrls: boolean; rolsuper: boolean }>(
    `SELECT rolname, rolbypassrls, rolsuper FROM pg_roles WHERE rolname IN ('app_user', 'platform_user')`,
  );
  for (const r of roles) {
    if (r.rolbypassrls || r.rolsuper)
      violations.push({ table: '-', rule: 'role-bypass', detail: `${r.rolname} bypasses RLS` });
  }
  return violations;
}
