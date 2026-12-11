import { Module } from '@nestjs/common';
import { AccessModule } from '../access';
import { SettingsModule } from '../../platform/settings';
import {
  BranchSchedulesController,
  DoctorsController,
  MasterToolsController,
  PlatformTerminologyController,
  TariffsController,
  TemplatesController,
} from './api/controllers';
import { MASTER_CONTROLLERS } from './api/masters.controller';
import { DoctorsService } from './application/doctors.service';
import { ImportsService } from './application/imports.service';
import { MastersService } from './application/masters.service';
import { SchedulesService } from './application/schedules.service';
import { TariffsService } from './application/tariffs.service';
import { TemplatesService } from './application/templates.service';
import { TerminologyService } from './application/terminology.service';

/** Master data (Phase 06): organization masters, tariffs, doctors, schedules, clinical templates, terminology. */
@Module({
  imports: [AccessModule, SettingsModule],
  controllers: [
    ...MASTER_CONTROLLERS,
    TariffsController,
    DoctorsController,
    BranchSchedulesController,
    TemplatesController,
    MasterToolsController,
    PlatformTerminologyController,
  ],
  providers: [
    MastersService,
    TerminologyService,
    TariffsService,
    SchedulesService,
    DoctorsService,
    TemplatesService,
    ImportsService,
  ],
  exports: [TariffsService, TerminologyService, MastersService],
})
export class MastersModule {}
