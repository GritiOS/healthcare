import { Module, OnModuleInit } from '@nestjs/common';
import { SettingsModule } from '../../platform/settings';
import { PatientLinkRegistry, PatientsModule } from '../patients';
import {
  ClinicalDocumentsController,
  PrescriptionsController,
  SensitiveRecordsController,
} from './api/controllers';
import { ClinicalDocumentsService } from './application/clinical-documents.service';
import { ClinicalSource } from './application/clinical-source';
import { PrescriptionsService } from './application/prescriptions.service';
import { SensitiveRecordsService } from './application/sensitive-records.service';

/**
 * Clinical Assessment (catalog G) and the EMR chart view (H): vitals, consultation notes and template notes with
 * draft → signed → amended versions (Phase 10). Phase 11 adds diagnosis and prescription kinds.
 */
@Module({
  imports: [SettingsModule, PatientsModule],
  controllers: [ClinicalDocumentsController, PrescriptionsController, SensitiveRecordsController],
  providers: [ClinicalSource, ClinicalDocumentsService, PrescriptionsService, SensitiveRecordsService],
  exports: [ClinicalDocumentsService, SensitiveRecordsService],
})
export class ClinicalModule implements OnModuleInit {
  constructor(private readonly links: PatientLinkRegistry) {}

  /** Merges move clinical documents with the patient (PT-09); they appear on the timeline. */
  onModuleInit(): void {
    this.links.register('clinical_documents', { timelineResourceType: 'clinical_document' });
  }
}
