import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  AddChargeInput,
  addChargeSchema,
  billSchema,
  chargeSchema,
  CompleteVisitInput,
  completeVisitSchema,
  CreateDirectVisitInput,
  createDirectVisitSchema,
  endVisitSchema,
  holdVisitSchema,
  IssueBillInput,
  issueBillSchema,
  openVisitsQuerySchema,
  queueDisplayQuerySchema,
  queueDisplaySchema,
  reassignVisitSchema,
  ReferVisitInput,
  referVisitSchema,
  updateVisitSchema,
  visitBillingSchema,
  VisitListQuery,
  visitListQuerySchema,
  visitListSchema,
  visitSchema,
  worklistQuerySchema,
} from '@hms/contracts';
import { z } from 'zod';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { ApiContract, Errors, IfMatchVersion, ZBody, ZQuery } from '../../../platform/http';
import { AllowWhenReadOnly } from '../../../platform/tenancy';
import { BillsService, ChargesService } from '../../billing';
import { EncountersService } from '../application/encounters.service';
import { QueueDisplayService } from '../application/queue-display.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });
type Reason = { reason: string };

abstract class TenantController {
  constructor(protected readonly db: DatabaseService) {}
  protected tx<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => fn(db, tenantId));
  }
}

/**
 * OPD visits (Phase 09). Every write is allowed in read-only subscription states: open encounters can be
 * completed and billing can collect payments (OP-11).
 */
@ApiTags('OPD')
@TenantApi()
@Controller('api/v1/visits')
export class VisitsController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly visits: EncountersService,
    private readonly charges: ChargesService,
    private readonly bills: BillsService,
  ) {
    super(db);
  }

  @Get()
  @RequirePermission('encounter:view')
  @ApiContract({
    summary: 'Visits of a branch for a day (default today) or of a patient',
    query: visitListQuerySchema,
    response: visitListSchema,
  })
  list(@ZQuery(visitListQuerySchema) q: VisitListQuery) {
    return this.tx((db, t) => this.visits.list(db, t, q));
  }

  @Get('worklist')
  @RequirePermission('encounter:view')
  @ApiContract({
    summary: 'The signed-in doctor’s visits for a day',
    query: worklistQuerySchema,
    response: visitListSchema,
  })
  worklist(@ZQuery(worklistQuerySchema) q: z.infer<typeof worklistQuerySchema>) {
    return this.tx((db, t) => this.visits.worklist(db, t, q));
  }

  @Get('open')
  @RequirePermission('encounter:view')
  @ApiContract({
    summary: 'Visits still open from earlier days (R9-9)',
    query: openVisitsQuerySchema,
    response: visitListSchema,
  })
  open(@ZQuery(openVisitsQuerySchema) q: z.infer<typeof openVisitsQuerySchema>) {
    return this.tx((db, t) => this.visits.openFromEarlierDays(db, t, q.branchId));
  }

  @Get(':id')
  @RequirePermission('encounter:view')
  @ApiContract({ summary: 'Visit (opening it is logged)', response: visitSchema })
  get(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.visits.get(db, t, id));
  }

  @Patch(':id')
  @RequirePermission('encounter:view')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Change the reason for the visit', body: updateVisitSchema, response: visitSchema })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateVisitSchema) body: z.infer<typeof updateVisitSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.visits.updateReason(db, t, id, version, body.reason));
  }

  @Post('direct')
  @RequirePermission('encounter:manage')
  @ApiContract({
    summary: 'Open a direct visit for tests or procedures, without a staff doctor or token (R13-8)',
    body: createDirectVisitSchema,
    response: visitSchema,
    status: 201,
  })
  createDirect(@ZBody(createDirectVisitSchema) body: CreateDirectVisitInput) {
    return this.tx((db, t) => this.visits.createDirect(db, t, body));
  }

  @Post(':id/close-direct')
  @HttpCode(200)
  @RequirePermission('encounter:manage')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Close a direct visit at the desk (R13-8)', response: visitSchema })
  closeDirect(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.visits.closeDirect(db, t, id, version));
  }

  @Post(':id/start')
  @HttpCode(200)
  @RequirePermission('consultation:conduct')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Start the consultation (OP-02, OP-10)', response: visitSchema })
  start(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.visits.start(db, t, id, version));
  }

  @Post(':id/hold')
  @HttpCode(200)
  @RequirePermission('consultation:conduct')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Put on hold (sent for tests)', body: holdVisitSchema, response: visitSchema })
  hold(
    @Param('id', uuid) id: string,
    @ZBody(holdVisitSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.visits.hold(db, t, id, version, body.reason));
  }

  @Post(':id/resume')
  @HttpCode(200)
  @RequirePermission('consultation:conduct')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Resume a visit on hold', response: visitSchema })
  resume(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.visits.resume(db, t, id, version));
  }

  @Post(':id/complete')
  @HttpCode(200)
  @RequirePermission('consultation:conduct')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Complete the visit with a follow-up decision (OP-03)',
    body: completeVisitSchema,
    response: visitSchema,
  })
  complete(
    @Param('id', uuid) id: string,
    @ZBody(completeVisitSchema) body: CompleteVisitInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.visits.complete(db, t, id, version, body));
  }

  @Post(':id/refer')
  @RequirePermission('consultation:conduct')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Refer to another doctor today: a linked visit with its own token (D-07)',
    body: referVisitSchema,
    response: visitSchema,
    status: 201,
  })
  refer(@Param('id', uuid) id: string, @ZBody(referVisitSchema) body: ReferVisitInput) {
    return this.tx((db, t) => this.visits.refer(db, t, id, body));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('encounter:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Patient left before the consultation (OP-04)',
    body: endVisitSchema,
    response: visitSchema,
  })
  cancel(
    @Param('id', uuid) id: string,
    @ZBody(endVisitSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.visits.end(db, t, id, version, 'cancel', body.reason));
  }

  @Post(':id/entered-in-error')
  @HttpCode(200)
  @RequirePermission('encounter:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Created by mistake (wrong patient or duplicate) (OP-04)',
    body: endVisitSchema,
    response: visitSchema,
  })
  enteredInError(
    @Param('id', uuid) id: string,
    @ZBody(endVisitSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.visits.end(db, t, id, version, 'entered_in_error', body.reason));
  }

  @Post(':id/reassign')
  @HttpCode(200)
  @RequirePermission('encounter:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Move to another doctor before the consultation (OP-05)',
    body: reassignVisitSchema,
    response: visitSchema,
  })
  reassign(
    @Param('id', uuid) id: string,
    @ZBody(reassignVisitSchema) body: z.infer<typeof reassignVisitSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.visits.reassign(db, t, id, version, body.doctorId));
  }

  // --------------------------------------------------------------------------------------------- billing
  @Get(':id/billing')
  @RequirePermission('bill:view')
  @ApiContract({ summary: 'Charges, bills and payments of the visit', response: visitBillingSchema })
  billing(@Param('id', uuid) id: string) {
    return this.tx(async (db) => {
      const v = await this.visits.load(db, id, 'bill:view');
      return this.bills.forEncounter(db, v.id);
    });
  }

  @Post(':id/charges')
  @RequirePermission('charge:create')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Add a charge priced by tariff (OP-07)',
    body: addChargeSchema,
    response: chargeSchema,
    status: 201,
  })
  addCharge(@Param('id', uuid) id: string, @ZBody(addChargeSchema) body: AddChargeInput) {
    return this.tx(async (db, t) => {
      const v = await this.visits.load(db, id, 'charge:create');
      if (v.status === 'cancelled' || v.status === 'entered_in_error')
        throw Errors.invalidTransition('This visit was closed without care.');
      const row = await this.charges.post(db, t, this.visits.context(v), {
        ...body,
        origin: 'manual',
        doctorId: body.doctorId ?? v.doctorMembershipId,
      });
      return (await this.charges.describe(db, [row!]))[0]!;
    });
  }

  @Post(':id/bills')
  @RequirePermission('bill:create')
  @AllowWhenReadOnly()
  @ApiContract({
    summary:
      'Issue a bill from the visit’s unbilled charges, with an optional discount and payer share (R9-6, R13-1, R13-7)',
    body: issueBillSchema,
    response: billSchema,
    status: 201,
  })
  issueBill(@Param('id', uuid) id: string, @ZBody(issueBillSchema) body: IssueBillInput) {
    return this.tx(async (db, t) => {
      const v = await this.visits.load(db, id, 'bill:create');
      return this.bills.issue(db, t, this.visits.context(v), body);
    });
  }
}

@ApiTags('OPD')
@TenantApi()
@Controller('api/v1/queue-display')
export class QueueDisplayController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly display: QueueDisplayService,
  ) {
    super(db);
  }

  @Get()
  @RequirePermission('encounter:view')
  @ApiContract({
    summary: 'Waiting-room board: token numbers and doctor names only (OP-12)',
    query: queueDisplayQuerySchema,
    response: queueDisplaySchema,
  })
  board(@ZQuery(queueDisplayQuerySchema) q: z.infer<typeof queueDisplayQuerySchema>) {
    return this.tx((db, t) => this.display.board(db, t, q));
  }
}
