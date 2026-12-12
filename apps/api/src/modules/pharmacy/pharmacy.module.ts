import { Module } from '@nestjs/common';
import { BillingModule } from '../billing';
import { InventoryModule } from '../inventory';
import { PharmacyApiController } from './api/controllers';
import { PharmacySource } from './application/pharmacy-source';
import { PharmacyService } from './application/pharmacy.service';

/** Dispensing from the prescription queue, counter sales and customer returns (Phase 13B, R13-23 to R13-26). */
@Module({
  imports: [BillingModule, InventoryModule],
  controllers: [PharmacyApiController],
  providers: [PharmacySource, PharmacyService],
})
export class PharmacyModule {}
