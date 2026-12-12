import { Injectable } from '@nestjs/common';
import {
  fallbackLabDefinition,
  fallbackRadiologyDefinition,
  type InvestigationDefinition,
  type InvestigationDefinitionBody,
  type InvestigationKind,
} from '@hms/contracts';
import { and, desc, eq, inArray, max } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { DefinitionRow, investigationDefinitions } from '../infrastructure/schema';
import { DiagnosticsSource, InvestigationService } from './diagnostics-source';

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;

const toDefinition = (r: DefinitionRow): InvestigationDefinition => ({
  id: r.id,
  serviceId: r.serviceId,
  kind: r.kind,
  number: r.number,
  status: r.status,
  definition: r.definition,
  publishedAt: r.publishedAt?.toISOString() ?? null,
  version: r.version,
});

/**
 * Investigation definitions (R12-2, DF-01): organization-wide like the services they belong to, versioned like
 * clinical templates. Publishing a draft retires the previous published version; published versions never change.
 */
@Injectable()
export class DefinitionsService {
  constructor(
    private readonly audit: AuditService,
    private readonly source: DiagnosticsSource,
  ) {}

  private async service(
    db: Db,
    serviceId: string,
  ): Promise<InvestigationService & { kind: InvestigationKind }> {
    const s = (await this.source.services(db, [serviceId])).get(serviceId);
    if (!s) throw Errors.notFound('Service');
    if (s.kind !== 'lab' && s.kind !== 'radiology')
      throw Errors.validation([
        {
          field: 'serviceId',
          code: 'not_investigation',
          message: 'Only lab and radiology services have definitions.',
        },
      ]);
    return s as InvestigationService & { kind: InvestigationKind };
  }

  async listServices(db: Db, kind?: InvestigationKind) {
    const services = await this.source.investigationServices(db, kind);
    const rows = services.length
      ? await db
          .select()
          .from(investigationDefinitions)
          .where(
            and(
              inArray(
                investigationDefinitions.serviceId,
                services.map((s) => s.id),
              ),
              inArray(investigationDefinitions.status, ['draft', 'published']),
            ),
          )
      : [];
    const pick = (id: string, status: string) => {
      const d = rows.find((r) => r.serviceId === id && r.status === status);
      return d ? { id: d.id, number: d.number } : null;
    };
    return {
      data: services.map((s) => ({
        id: s.id,
        code: s.code,
        name: s.name,
        kind: s.kind,
        isActive: s.is_active,
        published: pick(s.id, 'published'),
        draft: pick(s.id, 'draft'),
      })),
    };
  }

  async versions(db: Db, serviceId: string) {
    await this.service(db, serviceId);
    const rows = await db
      .select()
      .from(investigationDefinitions)
      .where(eq(investigationDefinitions.serviceId, serviceId))
      .orderBy(desc(investigationDefinitions.number));
    return { data: rows.map(toDefinition) };
  }

  /** The published definition of a service, or the fallback (R12-2). */
  async current(
    db: Db,
    service: InvestigationService,
  ): Promise<{ id: string | null; number: number | null; definition: InvestigationDefinitionBody }> {
    const [row] = await db
      .select()
      .from(investigationDefinitions)
      .where(
        and(
          eq(investigationDefinitions.serviceId, service.id),
          eq(investigationDefinitions.status, 'published'),
        ),
      );
    if (row) return { id: row.id, number: row.number, definition: row.definition };
    return {
      id: null,
      number: null,
      definition: service.kind === 'lab' ? fallbackLabDefinition(service) : fallbackRadiologyDefinition(),
    };
  }

  async byId(db: Db, id: string): Promise<DefinitionRow | null> {
    const [row] = await db.select().from(investigationDefinitions).where(eq(investigationDefinitions.id, id));
    return row ?? null;
  }

  /** Starts a draft from the published version, or from the service's fallback. One draft at a time. */
  async newDraft(db: Db, tenantId: string, serviceId: string) {
    const s = await this.service(db, serviceId);
    const rows = await db
      .select()
      .from(investigationDefinitions)
      .where(eq(investigationDefinitions.serviceId, serviceId));
    if (rows.some((r) => r.status === 'draft'))
      throw Errors.conflict('This service already has a draft definition.', { code: 'draft_exists' });
    const published = rows.find((r) => r.status === 'published');
    const [{ n }] = (await db
      .select({ n: max(investigationDefinitions.number) })
      .from(investigationDefinitions)
      .where(eq(investigationDefinitions.serviceId, serviceId))) as [{ n: number | null }];
    const actor = actorId();
    const [row] = await db
      .insert(investigationDefinitions)
      .values({
        id: newId(),
        tenantId,
        serviceId,
        kind: s.kind,
        number: (n ?? 0) + 1,
        definition: published?.definition ?? (await this.current(db, s)).definition,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'investigation_definition.draft_created',
      resourceType: 'service',
      resourceId: serviceId,
      changes: { number: row!.number },
    });
    return toDefinition(row!);
  }

  async put(db: Db, tenantId: string, id: string, definition: InvestigationDefinitionBody, expected: number) {
    const row = await this.byId(db, id);
    if (!row) throw Errors.notFound('Definition');
    if (row.status !== 'draft')
      throw Errors.invalidTransition('Published definitions cannot be changed. Start a new draft.');
    if (definition.kind !== row.kind)
      throw Errors.validation([
        { field: 'definition.kind', code: 'kind_mismatch', message: `This is a ${row.kind} definition.` },
      ]);
    const [after] = await db
      .update(investigationDefinitions)
      .set({ definition, version: row.version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(investigationDefinitions.id, id), eq(investigationDefinitions.version, expected)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'investigation_definition.draft_saved',
      resourceType: 'service',
      resourceId: row.serviceId,
      changes: { number: row.number },
    });
    return toDefinition(after);
  }

  async publish(db: Db, tenantId: string, id: string, expected: number) {
    const row = await this.byId(db, id);
    if (!row) throw Errors.notFound('Definition');
    if (row.status !== 'draft') throw Errors.invalidTransition('Only a draft can be published.');
    if (row.version !== expected) throw Errors.versionMismatch();
    const actor = actorId();
    const now = new Date();
    await db
      .update(investigationDefinitions)
      .set({ status: 'retired', updatedAt: now, updatedBy: actor })
      .where(
        and(
          eq(investigationDefinitions.serviceId, row.serviceId),
          eq(investigationDefinitions.status, 'published'),
        ),
      );
    const [after] = await db
      .update(investigationDefinitions)
      .set({
        status: 'published',
        publishedAt: now,
        publishedBy: actor,
        version: row.version + 1,
        updatedAt: now,
        updatedBy: actor,
      })
      .where(and(eq(investigationDefinitions.id, id), eq(investigationDefinitions.version, expected)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'investigation_definition.published',
      resourceType: 'service',
      resourceId: row.serviceId,
      changes: { number: row.number },
    });
    return toDefinition(after);
  }
}
