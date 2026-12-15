import { Module } from '@nestjs/common';
import { SettingsModule } from '../../platform/settings';
import {
  PurchaseOrdersController,
  StockController,
  StockDocumentsController,
  StockReportsController,
  StoresController,
  VendorsController,
  ItemsController,
  IndentsController,
  TransfersController,
} from './api/controllers';
import { IndentsService } from './application/indents.service';
import { ItemsService } from './application/items.service';
import { TransfersService } from './application/transfers.service';
import { AdjustmentsService } from './application/adjustments.service';
import { InventorySource } from './application/inventory-source';
import { PoPrintService } from './application/po-print.service';
import { PurchasingService } from './application/purchasing.service';
import { StockReportsService } from './application/stock-reports.service';
import { StockService } from './application/stock.service';
import { StoresService } from './application/stores.service';

/**
 * Stock core and procurement core (Phase 13B, R13-20 to R13-22, R13-27, R13-28): stores, vendors, batches, the
 * stock ledger, purchase orders, goods receipts, purchase returns, adjustments, alerts and stock reports; general items, indents and store transfers (Phase 15C).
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
    ItemsController,
    IndentsController,
    TransfersController,
  ],
  providers: [
    InventorySource,
    StoresService,
    StockService,
    PurchasingService,
    AdjustmentsService,
    StockReportsService,
    PoPrintService,
    ItemsService,
    IndentsService,
    TransfersService,
  ],
  exports: [InventorySource, StoresService, StockService],
})
export class InventoryModule {}
