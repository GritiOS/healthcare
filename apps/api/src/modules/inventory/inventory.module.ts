import { Module } from '@nestjs/common';
import { SettingsModule } from '../../platform/settings';
import {
  PurchaseOrdersController,
  StockController,
  StockDocumentsController,
  StockReportsController,
  StoresController,
  VendorsController,
} from './api/controllers';
import { AdjustmentsService } from './application/adjustments.service';
import { InventorySource } from './application/inventory-source';
import { PoPrintService } from './application/po-print.service';
import { PurchasingService } from './application/purchasing.service';
import { StockReportsService } from './application/stock-reports.service';
import { StockService } from './application/stock.service';
import { StoresService } from './application/stores.service';

/**
 * Stock core and procurement core (Phase 13B, R13-20 to R13-22, R13-27, R13-28): stores, vendors, batches, the
 * stock ledger, purchase orders, goods receipts, purchase returns, adjustments, alerts and stock reports.
 */
@Module({
  imports: [SettingsModule],
  controllers: [
    StoresController,
    VendorsController,
    StockController,
    PurchaseOrdersController,
    StockDocumentsController,
    StockReportsController,
  ],
  providers: [
    InventorySource,
    StoresService,
    StockService,
    PurchasingService,
    AdjustmentsService,
    StockReportsService,
    PoPrintService,
  ],
  exports: [InventorySource, StoresService, StockService],
})
export class InventoryModule {}
