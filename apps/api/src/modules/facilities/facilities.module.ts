import { Module, OnModuleInit } from '@nestjs/common';
import { SettingsModule } from '../../platform/settings';
import { BillingModule } from '../billing';
import { BedHousekeeping, IpdModule } from '../ipd';
import { PatientLinkRegistry, PatientsModule } from '../patients';
import {
  AmbulanceController,
  AssetSchedulesController,
  AssetsController,
  AssetTicketsController,
  HousekeepingController,
} from './api/controllers';
import { AmbulanceService } from './application/ambulance.service';
import { AssetsService } from './application/assets.service';
import { FacilitiesSource } from './application/facilities-source';
import { HousekeepingService } from './application/housekeeping.service';

/**
 * Support services (Phase 15C, R15-44 to R15-47): the asset register and maintenance (schedules, breakdown tickets,
 * work records), housekeeping tasks (bed cleaning raised from IPD) and ambulance trips. Entitlement
 * `feature.module.stores`.
 */
@Module({
  imports: [SettingsModule, PatientsModule, BillingModule, IpdModule],
  controllers: [
    AssetsController,
    AssetSchedulesController,
    AssetTicketsController,
    HousekeepingController,
    AmbulanceController,
  ],
  providers: [FacilitiesSource, AssetsService, HousekeepingService, AmbulanceService],
})
export class FacilitiesModule implements OnModuleInit {
  constructor(
    private readonly links: PatientLinkRegistry,
    private readonly beds: BedHousekeeping,
    private readonly housekeeping: HousekeepingService,
  ) {}

  onModuleInit(): void {
    // Merges move ambulance trips with the patient (PT-09).
    this.links.register('ambulance_trips', { timelineResourceType: 'ambulance_trip' });
    // A bed left by a patient raises a cleaning task; a bed cleaned on the board closes it (R15-46).
    this.beds.register(this.housekeeping);
  }
}
