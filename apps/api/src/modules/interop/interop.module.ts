import { Module } from '@nestjs/common';
import { ClinicalModule } from '../clinical';
import { DiagnosticsModule } from '../diagnostics';
import { IntegrationsModule } from '../integrations';
import { PatientsModule } from '../patients';
import {
  AbdmBridgeController,
  AbdmController,
  ExternalLabController,
  FhirController,
  ImagingController,
  LabAnalyzersController,
  NhcxBridgeController,
  NhcxController,
} from './api/controllers';
import { AbdmRecords } from './application/abdm-records';
import { AbdmService } from './application/abdm.service';
import { FhirSource } from './application/fhir-source';
import { FhirService } from './application/fhir.service';
import { ImagingService } from './application/imaging.service';
import { LabInterfaceService } from './application/lab-interface.service';
import { NhcxService } from './application/nhcx.service';

/**
 * Interoperability (Phase 16D): the FHIR R4 read API, ABDM (ABHA, care contexts, consented sharing and requests),
 * the HL7 v2 laboratory interface, DICOMweb image links and NHCX claim bundles and submissions.
 */
@Module({
  imports: [PatientsModule, ClinicalModule, DiagnosticsModule, IntegrationsModule],
  controllers: [
    FhirController,
    LabAnalyzersController,
    ExternalLabController,
    ImagingController,
    AbdmController,
    AbdmBridgeController,
    NhcxController,
    NhcxBridgeController,
  ],
  providers: [
    FhirSource,
    FhirService,
    LabInterfaceService,
    ImagingService,
    AbdmRecords,
    AbdmService,
    NhcxService,
  ],
  exports: [AbdmService],
})
export class InteropModule {}
