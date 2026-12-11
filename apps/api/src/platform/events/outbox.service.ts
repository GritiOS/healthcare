import { Injectable } from '@nestjs/common';
import { RequestContextStore } from '../context/request-context';
import type { Db } from '../database/database.service';
import { newId } from '../database/ids';
import { outboxEvents } from './outbox.schema';

export interface DomainEvent {
  tenantId: string | null;
  type: string;
  aggregateType: string;
  aggregateId: string;
  /** Identifiers and non-sensitive facts only; never PHI. Consumers load details through module interfaces. */
  payload: Record<string, unknown>;
}

/** Writes domain events to the transactional outbox in the caller's transaction (ADR-0009). */
@Injectable()
export class OutboxService {
  async add(db: Db, event: DomainEvent): Promise<void> {
    await db.insert(outboxEvents).values({
      id: newId(),
      tenantId: event.tenantId,
      eventType: event.type,
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      payload: event.payload,
      requestId: RequestContextStore.get()?.requestId ?? null,
    });
  }
}
