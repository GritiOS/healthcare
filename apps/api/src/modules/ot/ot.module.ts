import { Module, OnModuleInit } from '@nestjs/common';
import { SettingsModule } from '../../platform/settings';
import { BillingModule } from '../billing';
import { InventoryModule } from '../inventory';
import { PatientLinkRegistry, PatientsModule } from '../patients';
import {
  AnaesthesiaTypesController,
  OtChecklistItemsController,
  OtSupplyLinesController,
  PackagesController,
  SurgeriesController,
  TheatresController,
} from './api/controllers';
import { OtSetupService } from './application/ot-setup.service';
import { OtSource } from './application/ot-source';
import { OtSupplyView } from './application/ot-supply-view';
import { OtSupplyService } from './application/ot-supply.service';
import { SurgeriesService } from './application/surgeries.service';

/**
 * Operation theatre (Phase 15B): theatres, anaesthesia types, the pre-operative checklist and packages; surgery
 * requests, bookings, the checklist and consent gate, intra-operative times, consumables and implants, OT charges and
 * the OT register. Operation notes and anaesthesia records are clinical documents (clinical module).
 */
@Module({
  imports: [SettingsModule, PatientsModule, BillingModule, InventoryModule],
  controllers: [
    TheatresController,
    AnaesthesiaTypesController,
    OtChecklistItemsController,
    PackagesController,
    SurgeriesController,
    OtSupplyLinesController,
  ],
  providers: [OtSource, OtSetupService, OtSupplyView, SurgeriesService, OtSupplyService],
})
export class OtModule implements OnModuleInit {
  constructor(private readonly links: PatientLinkRegistry) {}

  onModuleInit(): void {
    // Merges move surgeries and their consumable issues with the patient (PT-09).
    this.links.register('surgeries', { timelineResourceType: 'surgery' });
    this.links.register('ot_supplies', { timelineResourceType: 'ot_supply' });
  }
}
