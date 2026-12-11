import { Injectable } from '@nestjs/common';

export interface PublishedEvent {
  id: string;
  tenantId: string | null;
  type: string;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  occurredAt: string;
}

export interface EventHandlerRegistration {
  /** Unique handler name; also the BullMQ queue suffix. Handlers must be idempotent. */
  name: string;
  eventTypes: string[];
  handle(event: PublishedEvent): Promise<void>;
}

/** Subscribers to domain events. Modules register handlers at start-up in the worker. */
@Injectable()
export class EventHandlerRegistry {
  private readonly handlers = new Map<string, EventHandlerRegistration>();

  register(handler: EventHandlerRegistration): void {
    if (!/^[a-z][a-z0-9-]{2,60}$/.test(handler.name)) throw new Error(`Invalid handler name ${handler.name}`);
    if (this.handlers.has(handler.name)) throw new Error(`Duplicate event handler ${handler.name}`);
    this.handlers.set(handler.name, handler);
  }

  handlersFor(eventType: string): EventHandlerRegistration[] {
    return [...this.handlers.values()].filter((h) => h.eventTypes.includes(eventType));
  }

  all(): EventHandlerRegistration[] {
    return [...this.handlers.values()];
  }
}

export const eventQueueName = (handlerName: string) => `events-${handlerName}`;
