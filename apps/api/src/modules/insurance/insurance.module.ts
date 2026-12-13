import { Module, OnModuleInit } from '@nestjs/common';
import { SettingsModule } from '../../platform/settings';
import { BillingModule } from '../billing';
import { OpdModule } from '../opd';
import { PatientLinkRegistry, PatientsModule } from '../patients';
import {
  ClaimsController,
  InsuranceReportsController,
  PayersController,
  PreauthorizationsController,
  VisitInsuranceController,
} from './api/controllers';
import { ClaimsService } from './application/claims.service';
import { InsuranceReportsService } from './application/insurance-reports.service';
import { InsuranceSource } from './application/insurance-source';
import { PayersService } from './application/payers.service';
import { InsuranceContext, PreauthService } from './application/preauth.service';

/**
 * Insurance and TPA (Phase 15A): payers and their price lists, the payer of a visit, pre-authorizations with
 * enhancements, claims from bills with a payer share, settlements, and insurance reports.
 */
@Module({
  imports: [SettingsModule, PatientsModule, BillingModule, OpdModule],
  controllers: [
    PayersController,
    VisitInsuranceController,
    PreauthorizationsController,
    ClaimsController,
    InsuranceReportsController,
  ],
  providers: [
    InsuranceSource,
    InsuranceContext,
    PayersService,
    PreauthService,
    ClaimsService,
    InsuranceReportsService,
  ],
})
export class InsuranceModule implements OnModuleInit {
  constructor(private readonly links: PatientLinkRegistry) {}

  onModuleInit(): void {
    // Merges move pre-authorizations, claims and their documents with the patient (PT-09).
    this.links.register('preauthorizations', { timelineResourceType: 'preauthorization' });
    this.links.register('claims', { timelineResourceType: 'claim' });
    this.links.register('insurance_documents', {});
  }
}
