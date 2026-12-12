import { Module, OnModuleInit } from '@nestjs/common';
import { SettingsModule } from '../../platform/settings';
import { MastersModule } from '../masters';
import { PatientLinkRegistry, PatientsModule } from '../patients';
import { BillsController, ChargesController, PaymentsController } from './api/controllers';
import { BillingSource } from './application/billing-source';
import { BillPrintService } from './application/bill-print.service';
import { BillsService } from './application/bills.service';
import { ChargesService } from './application/charges.service';

/**
 * Charge service and basic OPD bills, payments and receipts (Phase 09, ADJ-05). Phase 13 completes billing
 * (discounts, refunds, credit notes, advances, reports) on the same tables.
 */
@Module({
  imports: [SettingsModule, MastersModule, PatientsModule],
  controllers: [ChargesController, BillsController, PaymentsController],
  providers: [BillingSource, ChargesService, BillsService, BillPrintService],
  exports: [ChargesService, BillsService],
})
export class BillingModule implements OnModuleInit {
  constructor(private readonly links: PatientLinkRegistry) {}

  /** Merges move charges, bills and payments with the patient (PT-09). */
  onModuleInit(): void {
    this.links.register('charges', { timelineResourceType: 'charge' });
    this.links.register('bills', { timelineResourceType: 'bill' });
    this.links.register('payments', { timelineResourceType: 'payment' });
  }
}
