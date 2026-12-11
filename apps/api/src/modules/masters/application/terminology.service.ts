import { Injectable } from '@nestjs/common';
import type { CodeReference, CodeSystem, CodeSystemVersion } from '@hms/contracts';
import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { codes, codeSystems, codeSystemVersions } from '../infrastructure/schema';

type VersionRow = typeof codeSystemVersions.$inferSelect;
const toVersion = (r: VersionRow): CodeSystemVersion => ({
  id: r.id,
  systemCode: r.systemCode,
  label: r.label,
  status: r.status as CodeSystemVersion['status'],
  sourceNote: r.sourceNote,
  codeCount: r.codeCount,
  publishedAt: r.publishedAt?.toISOString() ?? null,
  createdAt: r.createdAt.toISOString(),
  version: r.version,
});

/**
 * Platform terminology (D-08): versioned code systems imported by Super Admin from licensed sources. Nothing is
 * seeded. Published versions are immutable (database trigger); superseded versions stay readable so stored
 * references keep their meaning (MD-06, MD-07, MD-08).
 */
@Injectable()
export class TerminologyService {
  constructor(private readonly audit: AuditService) {}

  async systems(db: Db): Promise<CodeSystem[]> {
    const systems = await db.select().from(codeSystems).orderBy(asc(codeSystems.code));
    const versions = await db.select().from(codeSystemVersions).orderBy(desc(codeSystemVersions.createdAt));
    return systems.map((s) => ({
      code: s.code,
      name: s.name,
      description: s.description,
      licenceNote: s.licenceNote,
      versions: versions.filter((v) => v.systemCode === s.code).map(toVersion),
    }));
  }

  async createVersion(db: Db, systemCode: string, input: { label: string; sourceNote: string }) {
    const [system] = await db.select().from(codeSystems).where(eq(codeSystems.code, systemCode));
    if (!system) throw Errors.notFound('Code system');
    const actor = RequestContextStore.get()?.actor?.id ?? null;
    const [row] = await db
      .insert(codeSystemVersions)
      .values({
        id: newId(),
        systemCode,
        label: input.label,
        sourceNote: input.sourceNote,
        createdBy: actor,
        updatedBy: actor,
      })
      .onConflictDoNothing()
      .returning();
    if (!row) throw Errors.conflict('This code system already has a draft, or the label is already used.');
    await this.audit.record(db, {
      tenantId: null,
      action: 'terminology.version_created',
      resourceType: 'code_system_version',
      resourceId: row.id,
      changes: { systemCode, label: input.label },
    });
    return toVersion(row);
  }

  private async draft(db: Db, versionId: string): Promise<VersionRow> {
    const [v] = await db
      .select()
      .from(codeSystemVersions)
      .where(eq(codeSystemVersions.id, versionId))
      .for('update');
    if (!v) throw Errors.notFound('Code system version');
    if (v.status !== 'draft')
      throw Errors.invalidTransition('Only draft versions can change; create a new version.');
    return v;
  }

  /** Adds or replaces codes in a draft (batches of up to 5,000 per call). */
  async importCodes(
    db: Db,
    versionId: string,
    rows: { code: string; display: string; parentCode?: string }[],
  ) {
    await this.draft(db, versionId);
    const seen = new Set<string>();
    const errors = rows.flatMap((r, i) => {
      if (seen.has(r.code))
        return [{ field: `codes.${i}.code`, code: 'duplicate', message: `Code ${r.code} appears twice.` }];
      seen.add(r.code);
      return [];
    });
    if (errors.length) throw Errors.validation(errors.slice(0, 50));
    await db
      .insert(codes)
      .values(
        rows.map((r) => ({ versionId, code: r.code, display: r.display, parentCode: r.parentCode ?? null })),
      )
      .onConflictDoUpdate({
        target: [codes.versionId, codes.code],
        set: { display: sql`excluded.display`, parentCode: sql`excluded.parent_code` },
      });
    const [{ n } = { n: 0 }] = await db
      .select({ n: count() })
      .from(codes)
      .where(eq(codes.versionId, versionId));
    const [row] = await db
      .update(codeSystemVersions)
      .set({ codeCount: Number(n), updatedAt: new Date(), version: sql`${codeSystemVersions.version} + 1` })
      .where(eq(codeSystemVersions.id, versionId))
      .returning();
    return toVersion(row!);
  }

  async deleteDraft(db: Db, versionId: string) {
    const v = await this.draft(db, versionId);
    await db.delete(codes).where(eq(codes.versionId, versionId));
    await db.delete(codeSystemVersions).where(eq(codeSystemVersions.id, versionId));
    await this.audit.record(db, {
      tenantId: null,
      action: 'terminology.draft_deleted',
      resourceType: 'code_system_version',
      resourceId: versionId,
      changes: { systemCode: v.systemCode, label: v.label },
    });
  }

  async publish(db: Db, versionId: string, expectedVersion: number) {
    const v = await this.draft(db, versionId);
    if (v.version !== expectedVersion) throw Errors.versionMismatch();
    if (v.codeCount === 0) throw Errors.invalidTransition('Import codes before publishing.');
    await db
      .update(codeSystemVersions)
      .set({ status: 'superseded', updatedAt: new Date(), version: sql`${codeSystemVersions.version} + 1` })
      .where(
        and(eq(codeSystemVersions.systemCode, v.systemCode), eq(codeSystemVersions.status, 'published')),
      );
    const [row] = await db
      .update(codeSystemVersions)
      .set({
        status: 'published',
        publishedAt: new Date(),
        updatedAt: new Date(),
        updatedBy: RequestContextStore.get()?.actor?.id ?? null,
        version: sql`${codeSystemVersions.version} + 1`,
      })
      .where(eq(codeSystemVersions.id, versionId))
      .returning();
    await this.audit.record(db, {
      tenantId: null,
      action: 'terminology.version_published',
      resourceType: 'code_system_version',
      resourceId: versionId,
      changes: { systemCode: v.systemCode, label: v.label, codeCount: v.codeCount },
    });
    return toVersion(row!);
  }

  /** Search the published version (or a given readable version) by code prefix or words in the display text. */
  async search(db: Db, systemCode: string, q: { q: string; versionId?: string; limit: number }) {
    const [version] = await db
      .select()
      .from(codeSystemVersions)
      .where(
        and(
          eq(codeSystemVersions.systemCode, systemCode),
          q.versionId
            ? and(
                eq(codeSystemVersions.id, q.versionId),
                inArray(codeSystemVersions.status, ['published', 'superseded']),
              )
            : eq(codeSystemVersions.status, 'published'),
        ),
      );
    if (!version) return { version: null, data: [] };
    const term = q.q.toLowerCase();
    const like = `%${term.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    const rows = await db
      .select({ code: codes.code, display: codes.display, parentCode: codes.parentCode })
      .from(codes)
      .where(
        and(
          eq(codes.versionId, version.id),
          sql`(lower(${codes.code}) LIKE ${`${term.replace(/[%_\\]/g, (c) => `\\${c}`)}%`} OR ${codes.display} ILIKE ${like})`,
        ),
      )
      .orderBy(sql`CASE WHEN lower(${codes.code}) LIKE ${`${term}%`} THEN 0 ELSE 1 END`, asc(codes.code))
      .limit(q.limit);
    return { version: toVersion(version), data: rows };
  }

  /** Resolves a chosen code to a stored reference (code, version, display) — MD-07. */
  async reference(
    db: Db,
    systemCode: string,
    input: { versionId: string; code: string },
    field: string,
  ): Promise<{ versionId: string; code: string; display: string }> {
    const [hit] = await db
      .select({
        display: codes.display,
        status: codeSystemVersions.status,
        system: codeSystemVersions.systemCode,
      })
      .from(codes)
      .innerJoin(codeSystemVersions, eq(codeSystemVersions.id, codes.versionId))
      .where(and(eq(codes.versionId, input.versionId), eq(codes.code, input.code)));
    if (!hit || hit.system !== systemCode || hit.status === 'draft')
      throw Errors.validation([
        {
          field,
          code: 'not_found',
          message: `Code ${input.code} is not in a published ${systemCode} version.`,
        },
      ]);
    return { versionId: input.versionId, code: input.code, display: hit.display };
  }

  /** Builds API references for stored (versionId, code, display) triples. */
  async describe(
    db: Db,
    refs: { versionId: string | null; code: string | null; display: string | null }[],
  ): Promise<(CodeReference | null)[]> {
    const ids = [...new Set(refs.map((r) => r.versionId).filter((x): x is string => !!x))];
    const versions = ids.length
      ? await db.select().from(codeSystemVersions).where(inArray(codeSystemVersions.id, ids))
      : [];
    const byId = new Map(versions.map((v) => [v.id, v]));
    return refs.map((r) => {
      const v = r.versionId ? byId.get(r.versionId) : undefined;
      return v && r.code
        ? {
            system: v.systemCode,
            versionId: v.id,
            versionLabel: v.label,
            code: r.code,
            display: r.display ?? '',
          }
        : null;
    });
  }
}
