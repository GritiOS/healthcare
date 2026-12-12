import { Module, OnModuleInit } from '@nestjs/common';
import { SettingsModule } from '../../platform/settings';
import { MastersModule } from '../masters';
import { PatientLinkRegistry, PatientsModule } from '../patients';
import { BillsController, ChargesController, PaymentsController } from './api/controllers';
import {
  BillFinanceController,
  CashClosingsController,
  CreditNotesController,
  DepositsController,
  DiscountApprovalsController,
  FinanceReportsController,
  RefundsController,
  RevenueShareController,
} from './api/finance.controllers';
import { BillingSource } from './application/billing-source';
import { BillPrintService } from './application/bill-print.service';
import { BillsService } from './application/bills.service';
import { CashDay } from './application/cash-day';
import { ChargesService } from './application/charges.service';
import { ClosingsService } from './application/closings.service';
import { CreditNotesService } from './application/credit-notes.service';
import { DiscountsService } from './application/discounts.service';
import { MoneyService } from './application/money.service';
import { ReportsService } from './application/reports.service';
import { RevenueShareService } from './application/revenue-share.service';

/**
 * Charge service, bills, payments and receipts (Phase 09, ADJ-05), completed in Phase 13A: discounts with
 * approval, credit notes, refunds, deposits, payer share, day-end closing, finance reports and doctor revenue share.
 */
@Module({
  imports: [SettingsModule, MastersModule, PatientsModule],
  controllers: [
    ChargesController,
    BillsController,
    PaymentsController,
    BillFinanceController,
    CreditNotesController,
    DepositsController,
    RefundsController,
    DiscountApprovalsController,
    CashClosingsController,
    FinanceReportsController,
    RevenueShareController,
  ],
  providers: [
    BillingSource,
    CashDay,
    ChargesService,
    RevenueShareService,
    BillsService,
    CreditNotesService,
    MoneyService,
    DiscountsService,
    ClosingsService,
    ReportsService,
    BillPrintService,
  ],
  exports: [ChargesService, BillsService, CreditNotesService, CashDay],
})
export class BillingModule implements OnModuleInit {
  constructor(private readonly links: PatientLinkRegistry) {}

  /** Merges move charges, bills and payments with the patient (PT-09). */
  onModuleInit(): void {
    this.links.register('charges', { timelineResourceType: 'charge' });
    this.links.register('bills', { timelineResourceType: 'bill' });
    this.links.register('payments', { timelineResourceType: 'payment' });
    this.links.register('credit_notes', { timelineResourceType: 'credit_note' });
    this.links.register('deposits', { timelineResourceType: 'deposit' });
    this.links.register('refunds', { timelineResourceType: 'refund' });
    this.links.register('discount_approvals', { timelineResourceType: 'discount_approval' });
  }
}
