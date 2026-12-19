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
  EmergencyController,
  MedicalRecordsController,
  TriageCategoriesController,
} from './api/emergency.controllers';
import {
  AdmissionCareController,
  MedicationFrequenciesController,
  NursingRecordsController,
} from './api/nursing.controllers';
import { AdmissionAccess } from './application/admission-access';
import { AdmissionsService } from './application/admissions.service';
import { BedHousekeeping } from './application/bed-housekeeping';
import { BedChargesService } from './application/bed-charges.service';
import { EmergencyService } from './application/emergency.service';
import { IpdPrintService } from './application/ipd-print.service';
import { IpdReportsService } from './application/ipd-reports.service';
import { IpdSource } from './application/ipd-source';
import { IpdJobs } from './application/jobs';
import { MedicalRecordsService } from './application/medical-records.service';
import { MedicationService } from './application/medication.service';
import { NursingService } from './application/nursing.service';
import { WardSupplyService } from './application/ward-supply.service';
import { DischargeShareService } from './application/discharge-share.service';
import { InteropModule } from '../interop';
import { WardsService } from './application/wards.service';

/**
 * Wards, beds and IPD (Phase 14A): admissions, transfers, bed-day charges, discharge and reports. Nursing and
 * inpatient medication (Phase 14B): medication orders, MAR, ward supply, charting, handovers and the station board.
 * Emergency and medical records (Phase 14C): emergency cases, triage, bays, dispositions, MLC; discharged-file
 * review, deficiencies, record requests and releases.
 */
@Module({
  imports: [SettingsModule, PatientsModule, BillingModule, OpdModule, InventoryModule, InteropModule],
  controllers: [
    BedCategoriesController,
    WardsController,
    BedsController,
    AdmissionRequestsController,
    AdmissionsController,
    MedicationFrequenciesController,
    AdmissionCareController,
    NursingRecordsController,
    TriageCategoriesController,
    EmergencyController,
    MedicalRecordsController,
  ],
  providers: [
    IpdSource,
    BedHousekeeping,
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
    EmergencyService,
    MedicalRecordsService,
    DischargeShareService,
  ],
  exports: [IpdJobs, BedHousekeeping],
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
    this.links.register('emergency_cases', { timelineResourceType: 'emergency_case' });
    this.links.register('record_files', {});
    this.links.register('record_deficiencies', {});
    this.links.register('record_requests', {});
    // Active beds against `limit.beds` (R14-2).
    this.usage.registerGauge('beds', (db) => this.wards.activeBeds(db));
  }
}
