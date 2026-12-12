/** Public interface of the inventory module (stores, batches, stock movements). */
export { InventoryModule } from './inventory.module';
export { InventorySource, type MedicineInfo } from './application/inventory-source';
export { StoresService } from './application/stores.service';
export { StockService, type Allocation, type Posting, type StockDay } from './application/stock.service';
export { PharmacyController } from './api/controllers';
export { prescribedUnits } from './domain/rules';
export type { BatchRow, StoreRow } from './infrastructure/schema';
