import { Module } from '@nestjs/common';
import { SettingsModule } from '../../platform/settings';
import { PatientMergesController, PatientsController, PrivacyNoticesController } from './api/controllers';
import { DocumentsService } from './application/documents.service';
import { MergeService, PatientLinkRegistry } from './application/merge.service';
import { PatientsService } from './application/patients.service';
import { PrivacyService } from './application/privacy.service';
import { SummaryService } from './application/summary.service';

/** Patient management (Phase 07): registration, demographics, clinical summary, documents, consent, merges. */
@Module({
  imports: [SettingsModule],
  controllers: [PatientsController, PatientMergesController, PrivacyNoticesController],
  providers: [
    PatientsService,
    SummaryService,
    DocumentsService,
    PrivacyService,
    MergeService,
    PatientLinkRegistry,
  ],
  exports: [PatientsService, PatientLinkRegistry, DocumentsService],
})
export class PatientsModule {}
