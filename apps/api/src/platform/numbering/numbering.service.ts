import { Injectable } from '@nestjs/common';
import type { Db } from '../database/database.service';

export interface SequenceKey {
  tenantId: string;
  scopeType: 'organization' | 'hospital' | 'branch';
  scopeId: string;
  documentType: string;
  /** Period from `periodFor`; '' for never-resetting series. */
  period: string;
}

/**
 * Gap-free counters per tenant/scope/document type/period. The row lock taken by the upsert serializes concurrent
 * callers within the caller's transaction, so a rolled-back transaction does not consume a number.
 */
@Injectable()
export class NumberingService {
  async next(db: Db, key: SequenceKey): Promise<number> {
    const { rows } = await db.$client.query<{ value: string }>(
      `INSERT INTO app.number_sequences (tenant_id, scope_type, scope_id, document_type, period, next_value)
       VALUES ($1, $2, $3, $4, $5, 2)
       ON CONFLICT (tenant_id, scope_type, scope_id, document_type, period)
       DO UPDATE SET next_value = app.number_sequences.next_value + 1, updated_at = now()
       RETURNING next_value - 1 AS value`,
      [key.tenantId, key.scopeType, key.scopeId, key.documentType, key.period],
    );
    const value = rows[0]?.value;
    if (value === undefined) throw new Error('Numbering failed');
    return Number(value);
  }
}
