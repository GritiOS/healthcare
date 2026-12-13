import { Module, OnModuleInit } from '@nestjs/common';
import { SettingsModule } from '../../platform/settings';
import { UsageRegistry } from '../../platform/usage';
import { BillingModule } from '../billing';
import { InventoryModule } from '../inventory';
import { OpdModule } from '../opd';
import { PatientLinkRegistry, PatientsModule } from '../patients';
import {
  AdmissionRequestsController,
  AdmissionsController,
  BedCategoriesController,
  BedsController,
  WardsController,
} from './api/controllers';
import {
  AdmissionCareController,
  MedicationFrequenciesController,
  NursingRecordsController,
} from './api/nursing.controllers';
import { AdmissionAccess } from './application/admission-access';
import { AdmissionsService } from './application/admissions.service';
import { BedChargesService } from './application/bed-charges.service';
import { IpdPrintService } from './application/ipd-print.service';
import { IpdReportsService } from './application/ipd-reports.service';
import { IpdSource } from './application/ipd-source';
import { IpdJobs } from './application/jobs';
import { MedicationService } from './application/medication.service';
import { NursingService } from './application/nursing.service';
import { WardSupplyService } from './application/ward-supply.service';
import { WardsService } from './application/wards.service';

/**
 * Wards, beds and IPD (Phase 14A): admissions, transfers, bed-day charges, discharge and reports. Nursing and
 * inpatient medication (Phase 14B): medication orders, MAR, ward supply, charting, handovers and the station board.
 */
@Module({
  imports: [SettingsModule, PatientsModule, BillingModule, OpdModule, InventoryModule],
  controllers: [
    BedCategoriesController,
    WardsController,
    BedsController,
    AdmissionRequestsController,
    AdmissionsController,
    MedicationFrequenciesController,
    AdmissionCareController,
    NursingRecordsController,
  ],
  providers: [
    IpdSource,
    WardsService,
    BedChargesService,
    AdmissionsService,
    IpdPrintService,
    IpdReportsService,
    IpdJobs,
    AdmissionAccess,
    MedicationService,
    WardSupplyService,
    NursingService,
  ],
  exports: [IpdJobs],
})
export class IpdModule implements OnModuleInit {
  constructor(
    private readonly links: PatientLinkRegistry,
    private readonly usage: UsageRegistry,
    private readonly wards: WardsService,
  ) {}

  onModuleInit(): void {
    // Merges move admissions and requests with the patient (PT-09).
    this.links.register('admission_requests', { timelineResourceType: 'admission_request' });
    this.links.register('admissions', { timelineResourceType: 'admission' });
    this.links.register('medication_orders', { timelineResourceType: 'medication_order' });
    this.links.register('ward_supplies', { timelineResourceType: 'ward_supply' });
    // Active beds against `limit.beds` (R14-2).
    this.usage.registerGauge('beds', (db) => this.wards.activeBeds(db));
  }
}
