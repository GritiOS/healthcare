import { Injectable } from '@nestjs/common';
import { eq, inArray, or } from 'drizzle-orm';
import type { Db } from '../../../platform/database';
import type { CoveredIds, ScopeChain, ScopeRef, ScopeResolver, ScopeType } from '../../../platform/scopes';
import { branches, departments, hospitals, organizations } from '../infrastructure/schema';

/** Resolves organization/hospital/branch/department ancestry and coverage for authorization and settings. */
@Injectable()
export class OrganizationScopeResolver implements ScopeResolver {
  async resolve(db: Db, tenantId: string, scopeType: ScopeType, scopeId: string): Promise<ScopeChain | null> {
    switch (scopeType) {
      case 'organization': {
        const [row] = await db
          .select({ id: organizations.id })
          .from(organizations)
          .where(eq(organizations.id, scopeId));
        return row && row.id === tenantId ? { organizationId: tenantId } : null;
      }
      case 'hospital': {
        const [row] = await db.select({ id: hospitals.id }).from(hospitals).where(eq(hospitals.id, scopeId));
        return row ? { organizationId: tenantId, hospitalId: row.id } : null;
      }
      case 'branch': {
        const [row] = await db
          .select({ id: branches.id, hospitalId: branches.hospitalId })
          .from(branches)
          .where(eq(branches.id, scopeId));
        return row ? { organizationId: tenantId, hospitalId: row.hospitalId, branchId: row.id } : null;
      }
      case 'department': {
        const [row] = await db
          .select({ id: departments.id, branchId: departments.branchId, hospitalId: branches.hospitalId })
          .from(departments)
          .innerJoin(branches, eq(branches.id, departments.branchId))
          .where(eq(departments.id, scopeId));
        return row
          ? {
              organizationId: tenantId,
              hospitalId: row.hospitalId,
              branchId: row.branchId,
              departmentId: row.id,
            }
          : null;
      }
    }
  }

  async expand(db: Db, refs: ScopeRef[]): Promise<CoveredIds> {
    const out: CoveredIds = { hospitalIds: new Set(), branchIds: new Set(), departmentIds: new Set() };
    const hospitalRefs = refs.filter((r) => r.type === 'hospital').map((r) => r.id);
    const branchRefs = refs.filter((r) => r.type === 'branch').map((r) => r.id);
    for (const r of refs) if (r.type === 'department') out.departmentIds.add(r.id);
    hospitalRefs.forEach((id) => out.hospitalIds.add(id));
    if (refs.some((r) => r.type === 'organization')) {
      (await db.select({ id: hospitals.id }).from(hospitals)).forEach((r) => out.hospitalIds.add(r.id));
    }
    if (out.hospitalIds.size || branchRefs.length) {
      const rows = await db
        .select({ id: branches.id })
        .from(branches)
        .where(
          or(
            out.hospitalIds.size ? inArray(branches.hospitalId, [...out.hospitalIds]) : undefined,
            branchRefs.length ? inArray(branches.id, branchRefs) : undefined,
          ),
        );
      rows.forEach((r) => out.branchIds.add(r.id));
    }
    if (out.branchIds.size) {
      const rows = await db
        .select({ id: departments.id })
        .from(departments)
        .where(inArray(departments.branchId, [...out.branchIds]));
      rows.forEach((r) => out.departmentIds.add(r.id));
    }
    return out;
  }

  async codes(db: Db, branchId: string): Promise<{ hospitalCode: string; branchCode: string } | null> {
    const [row] = await db
      .select({ hospitalCode: hospitals.code, branchCode: branches.code })
      .from(branches)
      .innerJoin(hospitals, eq(hospitals.id, branches.hospitalId))
      .where(eq(branches.id, branchId));
    return row ?? null;
  }

  async names(db: Db, refs: { type: ScopeType; id: string }[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const ids = (t: ScopeType) => [...new Set(refs.filter((r) => r.type === t).map((r) => r.id))];
    const load = async (t: ScopeType, rows: Promise<{ id: string; name: string }[]>) =>
      (await rows).forEach((r) => out.set(`${t}:${r.id}`, r.name));
    const o = ids('organization');
    const h = ids('hospital');
    const b = ids('branch');
    const d = ids('department');
    await Promise.all([
      o.length
        ? load(
            'organization',
            db
              .select({ id: organizations.id, name: organizations.displayName })
              .from(organizations)
              .where(inArray(organizations.id, o)),
          )
        : null,
      h.length
        ? load(
            'hospital',
            db
              .select({ id: hospitals.id, name: hospitals.name })
              .from(hospitals)
              .where(inArray(hospitals.id, h)),
          )
        : null,
      b.length
        ? load(
            'branch',
            db.select({ id: branches.id, name: branches.name }).from(branches).where(inArray(branches.id, b)),
          )
        : null,
      d.length
        ? load(
            'department',
            db
              .select({ id: departments.id, name: departments.name })
              .from(departments)
              .where(inArray(departments.id, d)),
          )
        : null,
    ]);
    return out;
  }
}
