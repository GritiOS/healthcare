import { Module } from '@nestjs/common';
import { SettingsModule } from '../../platform/settings';
import {
  AccountingController,
  BankFilesController,
  BarcodeController,
  DevicePushController,
  DevicesController,
} from './api/controllers';
import { AccountingService } from './application/accounting.service';
import { BankFilesService } from './application/bank-files.service';
import { BarcodeService } from './application/barcode.service';
import { DeviceGuard, DevicesService } from './application/devices.service';

/**
 * Operations integrations (Phase 16E): accounting export with TDS, bank payment files, biometric device push and
 * barcode lookup. Discharge summary sharing lives with the IPD module.
 */
@Module({
  imports: [SettingsModule],
  controllers: [
    AccountingController,
    BankFilesController,
    DevicesController,
    DevicePushController,
    BarcodeController,
  ],
  providers: [AccountingService, BankFilesService, DevicesService, DeviceGuard, BarcodeService],
})
export class OperationsModule {}
