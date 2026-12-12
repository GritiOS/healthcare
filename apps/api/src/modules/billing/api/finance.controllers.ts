import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  ApplyDepositInput,
  applyDepositSchema,
  billSchema,
  cancelCreditNoteSchema,
  cashClosingListQuerySchema,
  cashClosingListSchema,
  cashClosingSchema,
  cashDayQuerySchema,
  cashDaySchema,
  CloseCashDayInput,
  closeCashDaySchema,
  creditNoteSchema,
  DecideDiscountApprovalInput,
  decideDiscountApprovalSchema,
  depositSchema,
  discountApprovalListQuerySchema,
  discountApprovalListSchema,
  discountApprovalSchema,
  FINANCE_REPORTS,
  FinanceReportKind,
  FinanceReportQuery,
  financeReportQuerySchema,
  financeReportSchema,
  IssueCreditNoteInput,
  issueCreditNoteSchema,
  ownRevenueShareStatementQuerySchema,
  patientDepositsSchema,
  PayRefundInput,
  payRefundSchema,
  ReceiveDepositInput,
  receiveDepositSchema,
  RecordPayoutInput,
  recordPayoutSchema,
  refundSchema,
  RequestDiscountApprovalInput,
  requestDiscountApprovalSchema,
  revenueShareRuleInputSchema,
  RevenueShareRuleInput,
  revenueShareRuleListQuerySchema,
  revenueShareRuleListSchema,
  revenueShareRuleSchema,
  revenueSharePayoutSchema,
  revenueShareStatementQuerySchema,
  revenueShareStatementSchema,
  voidDepositSchema,
  voidPayoutSchema,
  voidRefundSchema,
} from '@hms/contracts';
import type { Response } from 'express';
import { z } from 'zod';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { ApiContract, Errors, IfMatchVersion, ZBody, ZQuery } from '../../../platform/http';
import { AllowWhenReadOnly } from '../../../platform/tenancy';
import { BillPrintService } from '../application/bill-print.service';
import { BillsService } from '../application/bills.service';
import { ClosingsService } from '../application/closings.service';
import { CreditNotesService } from '../application/credit-notes.service';
import { DiscountsService } from '../application/discounts.service';
import { MoneyService } from '../application/money.service';
import { ReportsService } from '../application/reports.service';
import { RevenueShareService } from '../application/revenue-share.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });
type Reason = { reason: string };
const sendPdf = (res: Response, file: { bytes: Buffer; fileName: string }) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.fileName)}`);
  res.setHeader('Cache-Control', 'no-store');
  return new StreamableFile(file.bytes);
};

abstract class TenantController {
  constructor(protected readonly db: DatabaseService) {}
  protected tx<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => fn(db, tenantId));
  }
}

/** Bill-level money actions of Phase 13A. */
@ApiTags('Billing')
@TenantApi()
@Controller('api/v1/bills')
export class BillFinanceController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly bills: BillsService,
    private readonly notes: CreditNotesService,
    private readonly money: MoneyService,
  ) {
    super(db);
  }

  @Post(':id/deposit-payments')
  @RequirePermission('payment:collect')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Pay part of the patient share from a deposit (R13-6)',
    body: applyDepositSchema,
    response: billSchema,
    status: 201,
  })
  applyDeposit(@Param('id', uuid) id: string, @ZBody(applyDepositSchema) body: ApplyDepositInput) {
    return this.tx((db, t) => this.bills.applyDeposit(db, t, id, body));
  }

  @Get(':id/credit-notes')
  @RequirePermission('bill:view')
  @ApiContract({ summary: 'Credit notes of a bill', response: z.array(creditNoteSchema) })
  creditNotes(@Param('id', uuid) id: string) {
    return this.tx((db) => this.notes.forBill(db, id));
  }

  @Post(':id/credit-notes')
  @RequirePermission('credit_note:issue')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Issue a credit note for all or part of the bill (R13-2)',
    body: issueCreditNoteSchema,
    response: creditNoteSchema,
    status: 201,
  })
  issueCreditNote(@Param('id', uuid) id: string, @ZBody(issueCreditNoteSchema) body: IssueCreditNoteInput) {
    return this.tx((db, t) => this.notes.issue(db, t, id, body));
  }

  @Post(':id/refunds')
  @RequirePermission('refund:pay')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Refund money kept beyond what is owed after credit notes (R13-4)',
    body: payRefundSchema,
    response: refundSchema,
    status: 201,
  })
  refund(@Param('id', uuid) id: string, @ZBody(payRefundSchema) body: PayRefundInput) {
    return this.tx((db, t) => this.money.refundBill(db, t, id, body));
  }
}

@ApiTags('Billing')
@TenantApi()
@Controller('api/v1/credit-notes')
export class CreditNotesController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly notes: CreditNotesService,
    private readonly print: BillPrintService,
  ) {
    super(db);
  }

  @Get(':id')
  @RequirePermission('bill:view')
  @ApiContract({ summary: 'Credit note with lines', response: creditNoteSchema })
  get(@Param('id', uuid) id: string) {
    return this.tx((db) => this.notes.get(db, id));
  }

  @Get(':id/pdf')
  @RequirePermission('bill:view')
  @ApiContract({ summary: 'Credit note PDF (printing is logged)' })
  async pdf(@Param('id', uuid) id: string, @Res({ passthrough: true }) res: Response) {
    return sendPdf(res, await this.tx((db, t) => this.print.creditNotePdf(db, t, id)));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('credit_note:issue')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Cancel a credit note on the day it was issued, if nothing was refunded against it',
    body: cancelCreditNoteSchema,
    response: creditNoteSchema,
  })
  cancel(
    @Param('id', uuid) id: string,
    @ZBody(cancelCreditNoteSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.notes.cancel(db, t, id, version, body.reason));
  }
}

const patientDepositsQuerySchema = z.object({ patientId: z.uuid() });

@ApiTags('Billing')
@TenantApi()
@Controller('api/v1/deposits')
export class DepositsController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly money: MoneyService,
    private readonly print: BillPrintService,
  ) {
    super(db);
  }

  @Get()
  @RequirePermission('bill:view')
  @ApiContract({
    summary: "A patient's deposits and unused balance",
    query: patientDepositsQuerySchema,
    response: patientDepositsSchema,
  })
  forPatient(@ZQuery(patientDepositsQuerySchema) q: z.infer<typeof patientDepositsQuerySchema>) {
    return this.tx((db) => this.money.forPatient(db, q.patientId));
  }

  @Post()
  @RequirePermission('deposit:receive')
  @ApiContract({
    summary: 'Receive a deposit (advance) from a patient (R13-6)',
    body: receiveDepositSchema,
    response: depositSchema,
    status: 201,
  })
  receive(@ZBody(receiveDepositSchema) body: ReceiveDepositInput) {
    return this.tx((db, t) => this.money.receiveDeposit(db, t, body));
  }

  @Get(':id')
  @RequirePermission('bill:view')
  @ApiContract({ summary: 'Deposit', response: depositSchema })
  get(@Param('id', uuid) id: string) {
    return this.tx((db) => this.money.getDeposit(db, id));
  }

  @Get(':id/pdf')
  @RequirePermission('bill:view')
  @ApiContract({ summary: 'Deposit receipt PDF (printing is logged)' })
  async pdf(@Param('id', uuid) id: string, @Res({ passthrough: true }) res: Response) {
    return sendPdf(res, await this.tx((db, t) => this.print.depositPdf(db, t, id)));
  }

  @Post(':id/void')
  @HttpCode(200)
  @RequirePermission('deposit:receive')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Void an unused deposit on the day it was received',
    body: voidDepositSchema,
    response: depositSchema,
  })
  void(@Param('id', uuid) id: string, @ZBody(voidDepositSchema) body: Reason) {
    return this.tx((db, t) => this.money.voidDeposit(db, t, id, body.reason));
  }

  @Post(':id/refunds')
  @RequirePermission('refund:pay')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Refund the unused balance of a deposit',
    body: payRefundSchema,
    response: refundSchema,
    status: 201,
  })
  refund(@Param('id', uuid) id: string, @ZBody(payRefundSchema) body: PayRefundInput) {
    return this.tx((db, t) => this.money.refundDeposit(db, t, id, body));
  }
}

@ApiTags('Billing')
@TenantApi()
@Controller('api/v1/refunds')
export class RefundsController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly money: MoneyService,
    private readonly print: BillPrintService,
  ) {
    super(db);
  }

  @Get(':id')
  @RequirePermission('bill:view')
  @ApiContract({ summary: 'Refund', response: refundSchema })
  get(@Param('id', uuid) id: string) {
    return this.tx((db) => this.money.getRefund(db, id));
  }

  @Get(':id/pdf')
  @RequirePermission('bill:view')
  @ApiContract({ summary: 'Refund voucher PDF (printing is logged)' })
  async pdf(@Param('id', uuid) id: string, @Res({ passthrough: true }) res: Response) {
    return sendPdf(res, await this.tx((db, t) => this.print.refundPdf(db, t, id)));
  }

  @Post(':id/void')
  @HttpCode(200)
  @RequirePermission('refund:pay')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Void a wrongly entered refund on the day it was paid',
    body: voidRefundSchema,
    response: refundSchema,
  })
  void(@Param('id', uuid) id: string, @ZBody(voidRefundSchema) body: Reason) {
    return this.tx((db, t) => this.money.voidRefund(db, t, id, body.reason));
  }
}

@ApiTags('Billing')
@TenantApi()
@Controller('api/v1/discount-approvals')
export class DiscountApprovalsController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly discounts: DiscountsService,
  ) {
    super(db);
  }

  @Get()
  @RequirePermission('bill:view')
  @ApiContract({
    summary: 'Discount approval requests of a branch (last 7 days)',
    query: discountApprovalListQuerySchema,
    response: discountApprovalListSchema,
  })
  list(@ZQuery(discountApprovalListQuerySchema) q: z.infer<typeof discountApprovalListQuerySchema>) {
    return this.tx((db) => this.discounts.list(db, q));
  }

  @Post()
  @RequirePermission('bill:discount')
  @ApiContract({
    summary: 'Ask for a discount above the limit (R13-1); valid until the end of the day',
    body: requestDiscountApprovalSchema,
    response: discountApprovalSchema,
    status: 201,
  })
  request(@ZBody(requestDiscountApprovalSchema) body: RequestDiscountApprovalInput) {
    return this.tx((db, t) => this.discounts.request(db, t, body));
  }

  @Post(':id/decision')
  @HttpCode(200)
  @RequirePermission('discount:approve')
  @ApiContract({
    summary: 'Approve or reject a discount request',
    body: decideDiscountApprovalSchema,
    response: discountApprovalSchema,
  })
  decide(
    @Param('id', uuid) id: string,
    @ZBody(decideDiscountApprovalSchema) body: DecideDiscountApprovalInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.discounts.decide(db, t, id, version, body));
  }
}

@ApiTags('Billing')
@TenantApi()
@Controller('api/v1')
export class CashClosingsController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly closings: ClosingsService,
  ) {
    super(db);
  }

  @Get('cash-day')
  @RequirePermission('billing:close_day')
  @ApiContract({
    summary: "The signed-in cashier's day: totals per mode computed from records (R13-9)",
    query: cashDayQuerySchema,
    response: cashDaySchema,
  })
  day(@ZQuery(cashDayQuerySchema) q: z.infer<typeof cashDayQuerySchema>) {
    return this.tx((db, t) => this.closings.day(db, t, q));
  }

  @Post('cash-closings')
  @RequirePermission('billing:close_day')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Close the cashier day with the counted cash; later voids of that day are refused',
    body: closeCashDaySchema,
    response: cashClosingSchema,
    status: 201,
  })
  close(@ZBody(closeCashDaySchema) body: CloseCashDayInput) {
    return this.tx((db, t) => this.closings.close(db, t, body));
  }

  @Get('cash-closings')
  @RequirePermission('bill:view')
  @ApiContract({
    summary: 'Closings of a branch: all with finance_report:view, otherwise your own',
    query: cashClosingListQuerySchema,
    response: cashClosingListSchema,
  })
  list(@ZQuery(cashClosingListQuerySchema) q: z.infer<typeof cashClosingListQuerySchema>) {
    return this.tx((db) => this.closings.list(db, q));
  }
}

@ApiTags('Billing')
@TenantApi()
@Controller('api/v1/finance-reports')
export class FinanceReportsController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly reports: ReportsService,
  ) {
    super(db);
  }

  @Get(':kind')
  @RequirePermission('finance_report:view')
  @ApiContract({
    summary: `Finance report (${FINANCE_REPORTS.join(', ')}); format=csv downloads it (R13-10)`,
    query: financeReportQuerySchema,
    response: financeReportSchema,
  })
  async run(
    @Param('kind') kind: string,
    @ZQuery(financeReportQuerySchema) q: FinanceReportQuery,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!(FINANCE_REPORTS as readonly string[]).includes(kind)) throw Errors.notFound('Report');
    const report = await this.tx((db, t) => this.reports.run(db, t, kind as FinanceReportKind, q));
    if (q.format !== 'csv') return report;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${kind}-${q.from}-${q.to}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(Buffer.from(`\ufeff${this.reports.toCsv(report)}`, 'utf8'));
  }
}

@ApiTags('Billing')
@TenantApi()
@Controller('api/v1/revenue-share')
export class RevenueShareController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly shares: RevenueShareService,
  ) {
    super(db);
  }

  @Get('rules')
  @RequirePermission('revenue_share:manage')
  @ApiContract({
    summary: 'Revenue-share rules',
    query: revenueShareRuleListQuerySchema,
    response: revenueShareRuleListSchema,
  })
  rules(@ZQuery(revenueShareRuleListQuerySchema) q: z.infer<typeof revenueShareRuleListQuerySchema>) {
    return this.tx((db, t) => this.shares.listRules(db, t, q.doctorId));
  }

  @Post('rules')
  @RequirePermission('revenue_share:manage')
  @ApiContract({
    summary: 'Add a revenue-share rule (R13-11)',
    body: revenueShareRuleInputSchema,
    response: revenueShareRuleSchema,
    status: 201,
  })
  createRule(@ZBody(revenueShareRuleInputSchema) body: RevenueShareRuleInput) {
    return this.tx((db, t) => this.shares.createRule(db, t, body));
  }

  @Put('rules/:id')
  @RequirePermission('revenue_share:manage')
  @ApiContract({
    summary: 'Change a rule; bills already issued keep their stored shares (BL-07)',
    body: revenueShareRuleInputSchema,
    response: revenueShareRuleSchema,
  })
  updateRule(
    @Param('id', uuid) id: string,
    @ZBody(revenueShareRuleInputSchema) body: RevenueShareRuleInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.shares.updateRule(db, t, id, version, body));
  }

  @Get('statement')
  @RequirePermission('revenue_share:manage')
  @ApiContract({
    summary: "A doctor's statement for a period",
    query: revenueShareStatementQuerySchema,
    response: revenueShareStatementSchema,
  })
  statement(@ZQuery(revenueShareStatementQuerySchema) q: z.infer<typeof revenueShareStatementQuerySchema>) {
    return this.tx((db, t) => this.shares.statement(db, t, q));
  }

  @Get('my-statement')
  @RequirePermission('revenue_share:view_own')
  @ApiContract({
    summary: "The signed-in doctor's own statement",
    query: ownRevenueShareStatementQuerySchema,
    response: revenueShareStatementSchema,
  })
  own(@ZQuery(ownRevenueShareStatementQuerySchema) q: z.infer<typeof ownRevenueShareStatementQuerySchema>) {
    return this.tx((db, t) => this.shares.ownStatement(db, t, q));
  }

  @Post('payouts')
  @RequirePermission('revenue_share:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Record a payout to a doctor',
    body: recordPayoutSchema,
    response: revenueSharePayoutSchema,
    status: 201,
  })
  payout(@ZBody(recordPayoutSchema) body: RecordPayoutInput) {
    return this.tx((db, t) => this.shares.recordPayout(db, t, body));
  }

  @Post('payouts/:id/void')
  @HttpCode(200)
  @RequirePermission('revenue_share:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Void a wrongly recorded payout',
    body: voidPayoutSchema,
    response: revenueSharePayoutSchema,
  })
  voidPayout(@Param('id', uuid) id: string, @ZBody(voidPayoutSchema) body: Reason) {
    return this.tx((db, t) => this.shares.voidPayout(db, t, id, body.reason));
  }
}
