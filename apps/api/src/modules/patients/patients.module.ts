import { Module } from '@nestjs/common';
import { SettingsModule } from '../../platform/settings';
import {
  PatientMergesController,
  PatientsController,
  PrivacyNoticesController,
  RecordAccessController,
  RetentionController,
} from './api/controllers';
import { DocumentsService } from './application/documents.service';
import { MergeService, PatientLinkRegistry } from './application/merge.service';
import { PatientsService } from './application/patients.service';
import { PrivacyService } from './application/privacy.service';
import { RecordAccessService } from './application/record-access.service';
import { RetentionService } from './application/retention.service';
import { SummaryService } from './application/summary.service';

/** Patient management (Phase 07): registration, demographics, clinical summary, documents, consent, merges. */
@Module({
  imports: [SettingsModule],
  controllers: [
    PatientsController,
    PatientMergesController,
    PrivacyNoticesController,
    RecordAccessController,
    RetentionController,
  ],
  providers: [
    PatientsService,
    SummaryService,
    DocumentsService,
    PrivacyService,
    MergeService,
    PatientLinkRegistry,
    RecordAccessService,
    RetentionService,
  ],
  exports: [PatientsService, PatientLinkRegistry, DocumentsService, RecordAccessService],
})
export class PatientsModule {}
