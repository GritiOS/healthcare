/** Public interface of the orders module. */
export { OrdersModule } from './orders.module';
export { OrdersService, type OrderProcessingPatch } from './application/orders.service';
export type { OrderVisit } from './application/orders-source';
export { type ServiceOrderRow } from './infrastructure/schema';
