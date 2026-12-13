import { Module, OnModuleInit } from '@nestjs/common';
import { SettingsModule } from '../../platform/settings';
import { UsageRegistry } from '../../platform/usage';
import { BillingModule } from '../billing';
import { OpdModule } from '../opd';
import { PatientLinkRegistry, PatientsModule } from '../patients';
import {
  AdmissionRequestsController,
  AdmissionsController,
  BedCategoriesController,
  BedsController,
  WardsController,
} from './api/controllers';
import { AdmissionsService } from './application/admissions.service';
import { BedChargesService } from './application/bed-charges.service';
import { IpdPrintService } from './application/ipd-print.service';
import { IpdReportsService } from './application/ipd-reports.service';
import { IpdSource } from './application/ipd-source';
import { IpdJobs } from './application/jobs';
import { WardsService } from './application/wards.service';

/** Wards, beds and IPD (Phase 14A): admissions, transfers, bed-day charges, discharge and reports. */
@Module({
  imports: [SettingsModule, PatientsModule, BillingModule, OpdModule],
  controllers: [
    BedCategoriesController,
    WardsController,
    BedsController,
    AdmissionRequestsController,
    AdmissionsController,
  ],
  providers: [
    IpdSource,
    WardsService,
    BedChargesService,
    AdmissionsService,
    IpdPrintService,
    IpdReportsService,
    IpdJobs,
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
    // Active beds against `limit.beds` (R14-2).
    this.usage.registerGauge('beds', (db) => this.wards.activeBeds(db));
  }
}
