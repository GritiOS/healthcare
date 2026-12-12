import { Module, OnModuleInit } from '@nestjs/common';
import { SettingsModule } from '../../platform/settings';
import { BillingModule } from '../billing';
import { PatientLinkRegistry, PatientsModule } from '../patients';
import { DoctorSetsController, OrdersController } from './api/controllers';
import { DoctorSetsService } from './application/doctor-sets.service';
import { OrdersSource } from './application/orders-source';
import { OrdersService } from './application/orders.service';

/**
 * Orders (catalog H/I entry point, Phase 11): lab, radiology and procedure orders charged through the Charge
 * service, and doctors' personal sets. Phase 12 adds sample collection and results.
 */
@Module({
  imports: [SettingsModule, PatientsModule, BillingModule],
  controllers: [OrdersController, DoctorSetsController],
  providers: [OrdersSource, OrdersService, DoctorSetsService],
  exports: [OrdersService],
})
export class OrdersModule implements OnModuleInit {
  constructor(private readonly links: PatientLinkRegistry) {}

  /** Merges move orders with the patient (PT-09); they appear on the timeline. */
  onModuleInit(): void {
    this.links.register('service_orders', { timelineResourceType: 'service_order' });
  }
}
