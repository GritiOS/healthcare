import { Module, OnModuleInit } from '@nestjs/common';
import { SettingsModule } from '../../platform/settings';
import { OrdersModule } from '../orders';
import { PatientLinkRegistry, PatientsModule } from '../patients';
import {
  DiagnosticsSetupController,
  LabController,
  RadiologyController,
  ResultsController,
} from './api/controllers';
import { AttachmentsService } from './application/attachments.service';
import { DefinitionsService } from './application/definitions.service';
import { DiagnosticsSource } from './application/diagnostics-source';
import { ModalitiesService } from './application/modalities.service';
import { ProcessingService } from './application/processing.service';
import { ReportsService } from './application/reports.service';
import { ResultsService } from './application/results.service';

/**
 * Laboratory and radiology (catalog K and L, Phase 12): definitions, modalities, specimens, versioned results,
 * reports. Orders stay in the orders module; this module moves them through processing.
 */
@Module({
  imports: [SettingsModule, PatientsModule, OrdersModule],
  controllers: [DiagnosticsSetupController, LabController, RadiologyController, ResultsController],
  providers: [
    DiagnosticsSource,
    DefinitionsService,
    ModalitiesService,
    ProcessingService,
    ResultsService,
    ReportsService,
    AttachmentsService,
  ],
  exports: [ResultsService, ProcessingService],
})
export class DiagnosticsModule implements OnModuleInit {
  constructor(private readonly links: PatientLinkRegistry) {}

  /** Merges move specimens, results, acknowledgements and attachments with the patient (PT-09). */
  onModuleInit(): void {
    this.links.register('lab_specimens', { timelineResourceType: 'lab_specimen' });
    this.links.register('investigation_results');
    this.links.register('result_acknowledgements');
    this.links.register('order_attachments');
  }
}
