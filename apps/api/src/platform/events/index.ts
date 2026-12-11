export { OutboxService, type DomainEvent } from './outbox.service';
export {
  EventHandlerRegistry,
  eventQueueName,
  type EventHandlerRegistration,
  type PublishedEvent,
} from './event-handler.registry';
export { OutboxRelay } from './outbox-relay';
export { outboxEvents, platformSchema } from './outbox.schema';
