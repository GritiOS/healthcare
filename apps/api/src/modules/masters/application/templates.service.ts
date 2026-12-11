import { Injectable } from '@nestjs/common';
import type { ClinicalTemplate, TemplateDefinition } from '@hms/contracts';
import { and, asc, desc, eq, ilike, inArray, max, or, sql } from 'drizzle-orm';
import { AuditService, diffChanges } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { OutboxService } from '../../../platform/events';
import { Errors } from '../../../platform/http';
import { clinicalTemplates, clinicalTemplateVersions, specialties } from '../infrastructure/schema';

type TemplateRow = typeof clinicalTemplates.$inferSelect;
type VersionRow = typeof clinicalTemplateVersions.$inferSelect;
const EMPTY: TemplateDefinition = { sections: [] };

/**
 * Configurable clinical templates (MD-06). Versions are immutable once published; records made with a template
 * keep the version they used (Phase 09). No clinical content is seeded (MD-11).
 */
@Injectable()
export class TemplatesService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly outbox: OutboxService,
  ) {}

  private toVersion(v: VersionRow) {
    return {
      id: v.id,
      number: v.number,
      status: v.status as 'draft' | 'published' | 'retired',
      definition: v.definition as TemplateDefinition,
      publishedAt: v.publishedAt?.toISOString() ?? null,
      version: v.version,
    };
  }

  private async describe(db: Db, rows: TemplateRow[]): Promise<ClinicalTemplate[]> {
    if (!rows.length) return [];
    const versions = await db
      .select()
      .from(clinicalTemplateVersions)
      .where(
        inArray(
          clinicalTemplateVersions.templateId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(desc(clinicalTemplateVersions.number));
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      kind: r.kind as ClinicalTemplate['kind'],
      specialtyId: r.specialtyId,
      departmentId: r.departmentId,
      isActive: r.isActive,
      version: r.version,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      versions: versions.filter((v) => v.templateId === r.id).map((v) => this.toVersion(v)),
    }));
  }

  /** Department heads edit their department's templates; organization-wide templates need organization scope. */
  private async assertEdit(db: Db, departmentId: string | null) {
    if (!departmentId) return this.access.assertOrganization('clinical_template:edit');
    const chain = await this.access.chain(db, 'department', departmentId);
    if (!chain)
      throw Errors.validation([
        { field: 'departmentId', code: 'not_found', message: 'Department not found.' },
      ]);
    this.access.assert('clinical_template:edit', chain, 'Template');
  }

  private async checkRefs(db: Db, input: { specialtyId?: string | null; departmentId?: string | null }) {
    if (input.specialtyId) {
      const [s] = await db
        .select({ isActive: specialties.isActive })
        .from(specialties)
        .where(eq(specialties.id, input.specialtyId));
      if (!s?.isActive)
        throw Errors.validation([
          { field: 'specialtyId', code: 'not_found', message: 'Specialty not found or inactive.' },
        ]);
    }
    if (input.departmentId) {
      const { rows } = await db.execute<{ is_active: boolean }>(
        sql`SELECT is_active FROM app.departments WHERE id = ${input.departmentId}`,
      );
      if (!rows[0]?.is_active)
        throw Errors.validation([
          { field: 'departmentId', code: 'not_found', message: 'Department not found or inactive.' },
        ]);
    }
  }

  async list(db: Db, q: { search?: string; kind?: string; isActive?: boolean }) {
    const term = q.search ? `%${q.search.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : undefined;
    const rows = await db
      .select()
      .from(clinicalTemplates)
      .where(
        and(
          q.kind ? eq(clinicalTemplates.kind, q.kind) : undefined,
          q.isActive === undefined ? undefined : eq(clinicalTemplates.isActive, q.isActive),
          term ? or(ilike(clinicalTemplates.code, term), ilike(clinicalTemplates.name, term)) : undefined,
        ),
      )
      .orderBy(asc(clinicalTemplates.name))
      .limit(500);
    return this.describe(db, rows);
  }

  private async row(db: Db, id: string) {
    const [row] = await db.select().from(clinicalTemplates).where(eq(clinicalTemplates.id, id));
    if (!row) throw Errors.notFound('Template');
    return row;
  }

  async get(db: Db, id: string) {
    return (await this.describe(db, [await this.row(db, id)]))[0]!;
  }

  async create(
    db: Db,
    tenantId: string,
    input: { code: string; name: string; kind: string; specialtyId?: string; departmentId?: string },
  ) {
    await this.assertEdit(db, input.departmentId ?? null);
    await this.checkRefs(db, input);
    const actor = RequestContextStore.get()?.actor?.id ?? null;
    const [row] = await db
      .insert(clinicalTemplates)
      .values({
        id: newId(),
        tenantId,
        code: input.code,
        name: input.name,
        kind: input.kind,
        specialtyId: input.specialtyId ?? null,
        departmentId: input.departmentId ?? null,
        createdBy: actor,
        updatedBy: actor,
      })
      .onConflictDoNothing()
      .returning();
    if (!row) throw Errors.conflict('A template with this code already exists.', { field: 'code' });
    await db.insert(clinicalTemplateVersions).values({
      id: newId(),
      tenantId,
      templateId: row.id,
      number: 1,
      status: 'draft',
      definition: EMPTY,
      createdBy: actor,
      updatedBy: actor,
    });
    await this.audit.record(db, {
      tenantId,
      action: 'clinical_template.created',
      resourceType: 'clinical_template',
      resourceId: row.id,
    });
    return this.get(db, row.id);
  }

  async update(
    db: Db,
    tenantId: string,
    id: string,
    input: { name?: string; specialtyId?: string | null; departmentId?: string | null },
    expectedVersion: number,
  ) {
    const before = await this.row(db, id);
    await this.assertEdit(db, before.departmentId);
    if (input.departmentId !== undefined && input.departmentId !== before.departmentId)
      await this.assertEdit(db, input.departmentId);
    await this.checkRefs(db, input);
    return this.write(db, tenantId, before, expectedVersion, 'clinical_template.updated', input);
  }

  async setActive(
    db: Db,
    tenantId: string,
    id: string,
    active: boolean,
    expectedVersion: number,
    reason?: string,
  ) {
    const before = await this.row(db, id);
    await this.assertEdit(db, before.departmentId);
    if (before.isActive === active)
      throw Errors.invalidTransition(`Template is already ${active ? 'active' : 'inactive'}.`);
    return this.write(
      db,
      tenantId,
      before,
      expectedVersion,
      `clinical_template.${active ? 'activated' : 'deactivated'}`,
      { isActive: active },
      reason,
    );
  }

  private async write(
    db: Db,
    tenantId: string,
    before: TemplateRow,
    expectedVersion: number,
    action: string,
    values: Partial<TemplateRow>,
    reason?: string,
  ) {
    const [row] = await db
      .update(clinicalTemplates)
      .set({
        ...values,
        version: sql`${clinicalTemplates.version} + 1`,
        updatedAt: new Date(),
        updatedBy: RequestContextStore.get()?.actor?.id ?? null,
      })
      .where(and(eq(clinicalTemplates.id, before.id), eq(clinicalTemplates.version, expectedVersion)))
      .returning();
    if (!row) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action,
      resourceType: 'clinical_template',
      resourceId: row.id,
      reason,
      changes: diffChanges(before, row, ['name', 'specialtyId', 'departmentId', 'isActive']),
    });
    return this.get(db, row.id);
  }

  private async versionRow(db: Db, versionId: string) {
    const [v] = await db
      .select()
      .from(clinicalTemplateVersions)
      .where(eq(clinicalTemplateVersions.id, versionId));
    if (!v) throw Errors.notFound('Template version');
    const template = await this.row(db, v.templateId);
    return { v, template };
  }

  /** Starts a new draft from the latest published version (or empty). One draft at a time. */
  async newDraft(db: Db, tenantId: string, templateId: string) {
    const template = await this.row(db, templateId);
    await this.assertEdit(db, template.departmentId);
    const versions = await db
      .select()
      .from(clinicalTemplateVersions)
      .where(eq(clinicalTemplateVersions.templateId, templateId))
      .orderBy(desc(clinicalTemplateVersions.number));
    if (versions.some((v) => v.status === 'draft'))
      throw Errors.conflict('This template already has a draft.');
    const published = versions.find((v) => v.status === 'published');
    const [{ n }] = (await db
      .select({ n: max(clinicalTemplateVersions.number) })
      .from(clinicalTemplateVersions)
      .where(eq(clinicalTemplateVersions.templateId, templateId))) as [{ n: number | null }];
    const actor = RequestContextStore.get()?.actor?.id ?? null;
    await db.insert(clinicalTemplateVersions).values({
      id: newId(),
      tenantId,
      templateId,
      number: (n ?? 0) + 1,
      status: 'draft',
      definition: published?.definition ?? EMPTY,
      createdBy: actor,
      updatedBy: actor,
    });
    await this.audit.record(db, {
      tenantId,
      action: 'clinical_template.draft_created',
      resourceType: 'clinical_template',
      resourceId: templateId,
    });
    return this.get(db, templateId);
  }

  async putDefinition(
    db: Db,
    tenantId: string,
    versionId: string,
    definition: TemplateDefinition,
    expectedVersion: number,
  ) {
    const { v, template } = await this.versionRow(db, versionId);
    await this.assertEdit(db, template.departmentId);
    if (v.status !== 'draft')
      throw Errors.invalidTransition('Published versions cannot be changed. Start a new draft.');
    const [row] = await db
      .update(clinicalTemplateVersions)
      .set({
        definition,
        version: sql`${clinicalTemplateVersions.version} + 1`,
        updatedAt: new Date(),
        updatedBy: RequestContextStore.get()?.actor?.id ?? null,
      })
      .where(
        and(
          eq(clinicalTemplateVersions.id, versionId),
          eq(clinicalTemplateVersions.version, expectedVersion),
        ),
      )
      .returning();
    if (!row) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'clinical_template.draft_saved',
      resourceType: 'clinical_template',
      resourceId: template.id,
      changes: { versionNumber: v.number, sections: definition.sections.length },
    });
    return this.get(db, template.id);
  }

  async publish(db: Db, tenantId: string, versionId: string, expectedVersion: number) {
    const { v, template } = await this.versionRow(db, versionId);
    await this.assertEdit(db, template.departmentId);
    if (v.status !== 'draft') throw Errors.invalidTransition('Only a draft can be published.');
    if (v.version !== expectedVersion) throw Errors.versionMismatch();
    const def = v.definition as TemplateDefinition;
    if (!def.sections.some((s) => s.fields.length))
      throw Errors.invalidTransition('Add at least one field before publishing.');
    const actor = RequestContextStore.get()?.actor?.id ?? null;
    const now = new Date();
    await db
      .update(clinicalTemplateVersions)
      .set({
        status: 'retired',
        updatedAt: now,
        updatedBy: actor,
        version: sql`${clinicalTemplateVersions.version} + 1`,
      })
      .where(
        and(
          eq(clinicalTemplateVersions.templateId, template.id),
          eq(clinicalTemplateVersions.status, 'published'),
        ),
      );
    await db
      .update(clinicalTemplateVersions)
      .set({
        status: 'published',
        publishedAt: now,
        publishedBy: actor,
        updatedAt: now,
        updatedBy: actor,
        version: sql`${clinicalTemplateVersions.version} + 1`,
      })
      .where(eq(clinicalTemplateVersions.id, versionId));
    await this.audit.record(db, {
      tenantId,
      action: 'clinical_template.published',
      resourceType: 'clinical_template',
      resourceId: template.id,
      changes: { versionNumber: v.number },
    });
    await this.outbox.add(db, {
      tenantId,
      type: 'clinical_template.published',
      aggregateType: 'clinical_template',
      aggregateId: template.id,
      payload: { id: template.id, versionId, number: v.number },
    });
    return this.get(db, template.id);
  }

  async deleteDraft(db: Db, tenantId: string, versionId: string) {
    const { v, template } = await this.versionRow(db, versionId);
    await this.assertEdit(db, template.departmentId);
    if (v.status !== 'draft') throw Errors.invalidTransition('Only a draft can be discarded.');
    const others = await db
      .select({ id: clinicalTemplateVersions.id })
      .from(clinicalTemplateVersions)
      .where(eq(clinicalTemplateVersions.templateId, template.id));
    if (others.length === 1)
      throw Errors.invalidTransition('This is the only version. Deactivate the template instead.');
    await db.delete(clinicalTemplateVersions).where(eq(clinicalTemplateVersions.id, versionId));
    await this.audit.record(db, {
      tenantId,
      action: 'clinical_template.draft_discarded',
      resourceType: 'clinical_template',
      resourceId: template.id,
      changes: { versionNumber: v.number },
    });
    return this.get(db, template.id);
  }
}
