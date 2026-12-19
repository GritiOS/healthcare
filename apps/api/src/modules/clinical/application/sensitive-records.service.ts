import { Injectable } from '@nestjs/common';
import type { SensitiveRule, SensitiveRuleInput } from '@hms/contracts';
import { eq, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { AppError, Errors } from '../../../platform/http';
import { PatientsService, RecordAccessService } from '../../patients';
import { sensitiveRules } from '../infrastructure/schema';

type RuleRow = typeof sensitiveRules.$inferSelect;

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;

/** The fields of a clinical document the policy needs. */
export interface DocumentFacts {
  id: string;
  kind: string;
  encounterId: string;
  patientId: string;
  templateVersionId: string | null;
  authorMembershipId: string;
}

/**
 * R16-22 sensitive records. A document is sensitive when its visit is in a sensitive department or carries a signed
 * diagnosis with a sensitive code, or when it was written with a sensitive template. It is restricted for everyone
 * outside the treating team (the visit's doctor, the document's author, and staff assigned at the visit's
 * department) until they declare a reason (break-glass, EN-02).
 */
@Injectable()
export class SensitiveRecordsService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly patients: PatientsService,
    private readonly recordAccess: RecordAccessService,
  ) {}

  // ------------------------------------------------------------------------------------------------ the policy
  /** Ids of the documents the caller may not read in full. */
  async restricted(db: Db, docs: DocumentFacts[]): Promise<Set<string>> {
    const out = new Set<string>();
    if (!docs.length) return out;
    const rules = await db.select().from(sensitiveRules).where(eq(sensitiveRules.isActive, true));
    if (!rules.length) return out;
    const arr = (xs: (string | null)[]) => `{${[...new Set(xs.filter((x): x is string => !!x))].join(',')}}`;
    const departments = arr(rules.map((r) => r.departmentId));
    const templates = new Set(rules.map((r) => r.templateId).filter((x): x is string => !!x));
    const prefixes = rules.filter((r) => r.codePrefix).map((r) => `${r.codePrefix}%`);
    const visits = await db.execute<{
      id: string;
      department_id: string | null;
      doctor_id: string | null;
      sensitive: boolean;
    }>(
      sql`SELECT e.id::text, e.department_id::text, e.doctor_membership_id::text AS doctor_id,
                 (coalesce(e.department_id = ANY(${departments}::uuid[]), false)
                  OR EXISTS (SELECT 1 FROM app.clinical_documents d,
                                    jsonb_array_elements(coalesce(d.content -> 'entries', '[]'::jsonb)) x
                              WHERE d.encounter_id = e.id AND d.kind = 'diagnosis' AND d.status IN ('final', 'superseded')
                                AND upper(x -> 'code' ->> 'code') LIKE ANY (${`{${prefixes.join(',')}}`}::text[]))) AS sensitive
            FROM app.encounters e WHERE e.id = ANY(${arr(docs.map((d) => d.encounterId))}::uuid[])`,
    );
    const visit = new Map(visits.rows.map((v) => [v.id, v]));
    const versions =
      docs.some((d) => d.templateVersionId) && templates.size
        ? (
            await db.execute<{ id: string; template_id: string }>(
              sql`SELECT id::text, template_id::text FROM app.clinical_template_versions
                 WHERE id = ANY(${arr(docs.map((d) => d.templateVersionId))}::uuid[])`,
            )
          ).rows
        : [];
    const templateOf = new Map(versions.map((v) => [v.id, v.template_id]));
    const sensitive = docs.filter(
      (d) =>
        visit.get(d.encounterId)?.sensitive ||
        (d.templateVersionId && templates.has(templateOf.get(d.templateVersionId) ?? '')),
    );
    if (!sensitive.length) return out;
    const me = actorId();
    const grants = RequestContextStore.requireAccess();
    const myDepartments = new Set(
      grants
        .refs('clinical_document:view')
        .filter((r) => r.type === 'department')
        .map((r) => r.id),
    );
    // Pharmacists dispense from prescriptions, so prescriptions stay readable for them.
    const dispenser = grants.refs('pharmacy:dispense').length > 0;
    const opened = await this.recordAccess.openFor(
      db,
      sensitive.map((d) => d.patientId),
      'break_glass',
    );
    for (const d of sensitive) {
      const v = visit.get(d.encounterId);
      const team =
        (!!me && (d.authorMembershipId === me || v?.doctor_id === me)) ||
        (!!v?.department_id && myDepartments.has(v.department_id));
      if (!team && !opened.has(d.patientId) && !(dispenser && d.kind === 'prescription')) out.add(d.id);
    }
    return out;
  }

  /** Refuses a restricted document (for prints and shares). */
  async assertReadable(db: Db, doc: DocumentFacts): Promise<void> {
    if ((await this.restricted(db, [doc])).has(doc.id))
      throw new AppError(
        'permission-denied',
        'This record is restricted. Declare a reason to open it.',
        undefined,
        {
          code: 'break_glass_required',
        },
      );
  }

  /** Break-glass (EN-02): the caller declares a reason and may read the patient's sensitive records for an hour. */
  async breakGlass(db: Db, tenantId: string, patientId: string, reason: string) {
    const patient = await this.patients.load(db, patientId);
    if (patient.status === 'merged') throw Errors.invalidTransition('Open the surviving record.');
    return this.recordAccess.request(db, tenantId, patientId, 'break_glass', reason);
  }

  // ------------------------------------------------------------------------------------------------ rules
  private async describe(db: Db, rows: RuleRow[]): Promise<SensitiveRule[]> {
    const ids = `{${[...new Set(rows.flatMap((r) => [r.departmentId, r.templateId]).filter(Boolean))].join(',')}}`;
    const names = new Map(
      (
        await db.execute<{ id: string; name: string }>(sql`
          SELECT id::text, name FROM app.departments WHERE id = ANY(${ids}::uuid[])
          UNION ALL SELECT id::text, name FROM app.clinical_templates WHERE id = ANY(${ids}::uuid[])`)
      ).rows.map((x) => [x.id, x.name]),
    );
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      label: r.label,
      department: r.departmentId ? { id: r.departmentId, name: names.get(r.departmentId) ?? '' } : null,
      template: r.templateId ? { id: r.templateId, name: names.get(r.templateId) ?? '' } : null,
      codePrefix: r.codePrefix,
      isActive: r.isActive,
      version: r.version,
    }));
  }

  async list(db: Db) {
    const rows = await db.select().from(sensitiveRules).orderBy(sensitiveRules.kind, sensitiveRules.label);
    return { data: await this.describe(db, rows) };
  }

  async create(db: Db, tenantId: string, input: SensitiveRuleInput) {
    this.access.assertOrganization('sensitive_record:configure');
    try {
      const [row] = await db
        .insert(sensitiveRules)
        .values({
          id: newId(),
          tenantId,
          kind: input.kind,
          departmentId: input.departmentId ?? null,
          templateId: input.templateId ?? null,
          codePrefix: input.codePrefix ?? null,
          label: input.label,
          createdBy: actorId(),
          updatedBy: actorId(),
        })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'sensitive_rule.created',
        resourceType: 'sensitive_rule',
        resourceId: row!.id,
        changes: { kind: input.kind, label: input.label },
      });
      return (await this.describe(db, [row!]))[0]!;
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('This is already marked sensitive.', { code: 'duplicate' });
      if (isPgError(e, PG.FOREIGN_KEY_VIOLATION))
        throw Errors.validation([
          {
            field: input.kind === 'template' ? 'templateId' : 'departmentId',
            code: 'not_found',
            message: 'Not found.',
          },
        ]);
      throw e;
    }
  }

  async update(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: { label?: string; isActive?: boolean },
  ) {
    this.access.assertOrganization('sensitive_record:configure');
    const [before] = await db.select().from(sensitiveRules).where(eq(sensitiveRules.id, id)).for('update');
    if (!before) throw Errors.notFound('Sensitive rule');
    if (before.version !== version) throw Errors.versionMismatch();
    const [after] = await db
      .update(sensitiveRules)
      .set({ ...input, updatedAt: new Date(), updatedBy: actorId(), version: before.version + 1 })
      .where(eq(sensitiveRules.id, id))
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'sensitive_rule.updated',
      resourceType: 'sensitive_rule',
      resourceId: id,
      changes: { fields: Object.keys(input), isActive: after!.isActive },
    });
    return (await this.describe(db, [after!]))[0]!;
  }
}
