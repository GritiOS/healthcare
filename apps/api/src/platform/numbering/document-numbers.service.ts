import { Inject, Injectable } from '@nestjs/common';
import type { DocumentType, NumberingFormat } from '@hms/contracts';
import { sql } from 'drizzle-orm';
import type { Db } from '../database/database.service';
import { Errors } from '../http/app-error';
import { SCOPE_RESOLVER, ScopeResolver } from '../scopes/scopes';
import { SettingsService } from '../settings/settings.service';
import { formatNumber, periodFor } from './numbering';
import { NumberingService, SequenceKey } from './numbering.service';

export interface IssuedNumber {
  number: string;
  format: NumberingFormat;
}

/**
 * Document numbers from the `numbering.<type>` setting (branch → hospital → organization). The series decides which
 * counter is shared: one per organization, hospital (legal entity) or branch. Gap-free within the caller's
 * transaction (Phase 06 AC-06).
 */
@Injectable()
export class DocumentNumberService {
  constructor(
    private readonly numbering: NumberingService,
    private readonly settings: SettingsService,
    @Inject(SCOPE_RESOLVER) private readonly scopes: ScopeResolver,
  ) {}

  async issue(
    db: Db,
    tenantId: string,
    documentType: DocumentType,
    branchId: string,
    at = new Date(),
  ): Promise<IssuedNumber> {
    const ctx = await this.context(db, tenantId, documentType, branchId, at);
    const seq = await this.numbering.next(db, ctx.key);
    return { number: formatNumber(ctx.format.template, { ...ctx.values, seq }), format: ctx.format };
  }

  /** The next number without consuming it. */
  async preview(
    db: Db,
    tenantId: string,
    documentType: DocumentType,
    branchId: string,
    at = new Date(),
  ): Promise<IssuedNumber> {
    const ctx = await this.context(db, tenantId, documentType, branchId, at);
    const r = await db.execute<{ next_value: string }>(
      sql`SELECT next_value FROM app.number_sequences WHERE tenant_id = ${tenantId} AND scope_type = ${ctx.key.scopeType}
          AND scope_id = ${ctx.key.scopeId} AND document_type = ${documentType} AND period = ${ctx.key.period}`,
    );
    const seq = Number(r.rows[0]?.next_value ?? 1);
    return { number: formatNumber(ctx.format.template, { ...ctx.values, seq }), format: ctx.format };
  }

  private async context(db: Db, tenantId: string, documentType: DocumentType, branchId: string, at: Date) {
    const chain = await this.scopes.resolve(db, tenantId, 'branch', branchId);
    const codes = await this.scopes.codes(db, branchId);
    if (!chain || !codes) throw Errors.notFound('Branch');
    const ref = { scopeType: 'branch' as const, scopeId: branchId };
    const format = await this.settings.value<NumberingFormat>(db, tenantId, `numbering.${documentType}`, ref);
    const timeZone = await this.settings.value<string>(db, tenantId, 'general.timeZone', ref);
    const fyStartMonth = await this.settings.value<number>(
      db,
      tenantId,
      'finance.financialYearStartMonth',
      ref,
    );
    const scopeId =
      format.series === 'organization'
        ? tenantId
        : format.series === 'hospital'
          ? chain.hospitalId!
          : branchId;
    const key: SequenceKey = {
      tenantId,
      scopeType: format.series,
      scopeId,
      documentType,
      period: periodFor(format.reset, at, fyStartMonth, timeZone),
    };
    return {
      format,
      key,
      values: {
        date: at,
        timeZone,
        fyStartMonth,
        codes: { HOSPITAL: codes.hospitalCode, BRANCH: codes.branchCode },
      },
    };
  }
}
