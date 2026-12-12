import { Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  appointmentListQuerySchema,
  AppointmentListQuery,
  appointmentListSchema,
  appointmentSchema,
  BookAppointmentInput,
  bookAppointmentSchema,
  bookingTokenSchema,
  checkInSchema,
  confirmEmailCodeSchema,
  createLeaveSchema,
  CreateLeaveInput,
  createWaitlistSchema,
  CreateWaitlistInput,
  leaveListQuerySchema,
  onlineBookingLinkSchema,
  leaveListSchema,
  leaveSchema,
  leaveWithAffectedSchema,
  linkPatientSchema,
  MANAGE_TOKEN_HEADER,
  publicAppointmentSchema,
  publicBookingInfoSchema,
  PublicBookInput,
  publicBookResultSchema,
  publicBookSchema,
  publicCancelSchema,
  publicSlotsQuerySchema,
  publicSlotsSchema,
  queueEntrySchema,
  queueQuerySchema,
  queueSchema,
  reasonBodySchema,
  requestEmailCodeSchema,
  RescheduleAppointmentInput,
  rescheduleAppointmentSchema,
  scheduleDayQuerySchema,
  scheduleDaySchema,
  updateAppointmentSchema,
  WalkInInput,
  walkInSchema,
  waitlistEntrySchema,
  waitlistListSchema,
  waitlistQuerySchema,
} from '@hms/contracts';
import type { Request } from 'express';
import { z } from 'zod';
import { IdentityApi, TenantApi } from '../../../platform/auth';
import { AccessService, RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { ApiContract, IfMatchVersion, Public, ZBody, ZQuery } from '../../../platform/http';
import { AllowWhenReadOnly } from '../../../platform/tenancy';
import { AppointmentsService } from '../application/appointments.service';
import { LeavesService } from '../application/leaves.service';
import { PublicBookingService } from '../application/public-booking.service';
import { QueueService } from '../application/queue.service';
import { SchedulingService } from '../application/scheduling.service';
import { WaitlistService } from '../application/waitlist.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });
const tenant = () => RequestContextStore.requireTenantId();
type Reason = { reason: string };

abstract class TenantController {
  constructor(protected readonly db: DatabaseService) {}
  protected tx<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => fn(db, tenantId));
  }
}

@ApiTags('Appointments')
@TenantApi()
@Controller('api/v1/schedule')
export class ScheduleController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly scheduling: SchedulingService,
    private readonly access: AccessService,
    private readonly booking: PublicBookingService,
  ) {
    super(db);
  }

  @Get('online-booking-link')
  @RequirePermission('appointment:view')
  @ApiContract({ summary: 'Public booking page of the organization', response: onlineBookingLinkSchema })
  onlineBookingLink() {
    return this.tx((db, t) => this.booking.link(db, t));
  }

  @Get('day')
  @RequirePermission('appointment:view')
  @ApiContract({
    summary: 'Day view: doctors working at the branch, their sessions, leave and slots',
    query: scheduleDayQuerySchema,
    response: scheduleDaySchema,
  })
  day(@ZQuery(scheduleDayQuerySchema) q: z.infer<typeof scheduleDayQuerySchema>) {
    return this.tx(async (db, t) => {
      const chain = await this.access.chain(db, 'branch', q.branchId);
      if (chain) this.access.assert('appointment:view', chain, 'Branch');
      return this.scheduling.day(db, t, q.branchId, q.date, q.doctorId);
    });
  }
}

@ApiTags('Appointments')
@TenantApi()
@Controller('api/v1/appointments')
export class AppointmentsController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly appointments: AppointmentsService,
    private readonly queue: QueueService,
  ) {
    super(db);
  }

  @Get()
  @RequirePermission('appointment:view')
  @ApiContract({
    summary: 'Appointments of a branch (by time) or of a patient (newest first)',
    query: appointmentListQuerySchema,
    response: appointmentListSchema,
  })
  list(@ZQuery(appointmentListQuerySchema) q: AppointmentListQuery) {
    return this.tx((db) => this.appointments.list(db, q));
  }

  @Post()
  @RequirePermission('appointment:book')
  @ApiContract({
    summary: 'Book an appointment (AP-01/AP-02); a full slot needs an overbook reason',
    body: bookAppointmentSchema,
    response: appointmentSchema,
    status: 201,
  })
  book(@ZBody(bookAppointmentSchema) body: BookAppointmentInput) {
    return this.tx((db, t) => this.appointments.book(db, t, body));
  }

  @Get(':id')
  @RequirePermission('appointment:view')
  @ApiContract({ summary: 'Appointment', response: appointmentSchema })
  get(@Param('id', uuid) id: string) {
    return this.tx((db) => this.appointments.get(db, id));
  }

  @Patch(':id')
  @RequirePermission('appointment:book')
  @ApiContract({
    summary: 'Change notes or visit type',
    body: updateAppointmentSchema,
    response: appointmentSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateAppointmentSchema) body: z.infer<typeof updateAppointmentSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.appointments.update(db, t, id, version, body));
  }

  @Post(':id/confirm')
  @HttpCode(200)
  @RequirePermission('appointment:book')
  @ApiContract({ summary: 'Confirm an online request', response: appointmentSchema })
  confirm(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.appointments.confirm(db, t, id, version));
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermission('appointment:book')
  @ApiContract({
    summary: 'Reject an online request (reason required)',
    body: reasonBodySchema,
    response: appointmentSchema,
  })
  reject(
    @Param('id', uuid) id: string,
    @ZBody(reasonBodySchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.appointments.reject(db, t, id, version, body.reason));
  }

  @Post(':id/reschedule')
  @HttpCode(200)
  @RequirePermission('appointment:book')
  @ApiContract({
    summary: 'Move to another slot (AP-04): returns the new appointment',
    body: rescheduleAppointmentSchema,
    response: appointmentSchema,
  })
  reschedule(
    @Param('id', uuid) id: string,
    @ZBody(rescheduleAppointmentSchema) body: RescheduleAppointmentInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.appointments.reschedule(db, t, id, version, body));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('appointment:book')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Cancel (reason required, AP-03)',
    body: reasonBodySchema,
    response: appointmentSchema,
  })
  cancel(
    @Param('id', uuid) id: string,
    @ZBody(reasonBodySchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.appointments.cancel(db, t, id, version, body.reason));
  }

  @Post(':id/check-in')
  @HttpCode(200)
  @RequirePermission('appointment:book')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Check in on the appointment day: issues a token (AP-06)',
    body: checkInSchema,
    response: appointmentSchema,
  })
  checkIn(
    @Param('id', uuid) id: string,
    @ZBody(checkInSchema) body: z.infer<typeof checkInSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) =>
      this.appointments.checkIn(
        db,
        t,
        id,
        version,
        this.queue.forAppointment(db, t, body.priority?.reason, body.reason),
      ),
    );
  }

  @Post(':id/link-patient')
  @HttpCode(200)
  @RequirePermission('appointment:book')
  @ApiContract({
    summary: 'Link an online booking to a registered patient (R8-1)',
    body: linkPatientSchema,
    response: appointmentSchema,
  })
  link(
    @Param('id', uuid) id: string,
    @ZBody(linkPatientSchema) body: z.infer<typeof linkPatientSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.appointments.linkPatient(db, t, id, version, body.patientId));
  }

  @Post(':id/no-show')
  @HttpCode(200)
  @RequirePermission('appointment:book')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Mark as no-show (after the start time)', response: appointmentSchema })
  noShow(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.appointments.markNoShow(db, t, id, version));
  }

  @Post(':id/undo-no-show')
  @HttpCode(200)
  @RequirePermission('appointment:book')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Undo a no-show on the appointment day (AP-07)', response: appointmentSchema })
  undoNoShow(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.appointments.undoNoShow(db, t, id, version));
  }
}

@ApiTags('Appointments')
@TenantApi()
@Controller('api/v1/queue')
export class QueueController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly queue: QueueService,
  ) {
    super(db);
  }

  @Get()
  @RequirePermission('appointment:view')
  @ApiContract({
    summary: 'Queue of a branch for a day (default today)',
    query: queueQuerySchema,
    response: queueSchema,
  })
  list(@ZQuery(queueQuerySchema) q: z.infer<typeof queueQuerySchema>) {
    return this.tx((db, t) => this.queue.list(db, t, q));
  }

  @Post('walk-in')
  @RequirePermission('queue:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Issue a walk-in token',
    body: walkInSchema,
    response: queueEntrySchema,
    status: 201,
  })
  walkIn(@ZBody(walkInSchema) body: WalkInInput) {
    return this.tx((db, t) => this.queue.walkIn(db, t, body));
  }

  @Post(':id/call')
  @HttpCode(200)
  @RequirePermission('queue:manage')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Call (or call again)', response: queueEntrySchema })
  call(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.queue.act(db, t, id, 'call'));
  }

  @Post(':id/complete')
  @HttpCode(200)
  @RequirePermission('queue:manage')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Mark as seen', response: queueEntrySchema })
  complete(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.queue.act(db, t, id, 'complete'));
  }

  @Post(':id/left')
  @HttpCode(200)
  @RequirePermission('queue:manage')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Patient left without being seen', response: queueEntrySchema })
  left(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.queue.act(db, t, id, 'left'));
  }

  @Post(':id/return')
  @HttpCode(200)
  @RequirePermission('queue:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Patient came back: waiting again with the same token',
    response: queueEntrySchema,
  })
  returnToQueue(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.queue.act(db, t, id, 'return'));
  }
}

@ApiTags('Appointments')
@TenantApi()
@Controller('api/v1/doctor-leaves')
export class LeavesController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly leaves: LeavesService,
  ) {
    super(db);
  }

  @Get()
  @RequirePermission('appointment:view')
  @ApiContract({ summary: 'Doctor leave and blocks', query: leaveListQuerySchema, response: leaveListSchema })
  list(@ZQuery(leaveListQuerySchema) q: z.infer<typeof leaveListQuerySchema>) {
    return this.tx((db) => this.leaves.list(db, q));
  }

  @Post()
  @RequirePermission('schedule:edit')
  @ApiContract({
    summary: 'Add leave or a block; lists affected appointments, cancels nothing (AP-05)',
    body: createLeaveSchema,
    response: leaveWithAffectedSchema,
    status: 201,
  })
  create(@ZBody(createLeaveSchema) body: CreateLeaveInput) {
    return this.tx((db, t) => this.leaves.create(db, t, body));
  }

  @Get(':id')
  @RequirePermission('appointment:view')
  @ApiContract({ summary: 'Leave with the appointments it affects', response: leaveWithAffectedSchema })
  get(@Param('id', uuid) id: string) {
    return this.tx((db) => this.leaves.get(db, id));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('schedule:edit')
  @ApiContract({ summary: 'Cancel leave (slots return)', response: leaveSchema })
  cancel(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.leaves.cancel(db, t, id, version));
  }
}

@ApiTags('Appointments')
@TenantApi()
@Controller('api/v1/waitlist')
export class WaitlistController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly waitlist: WaitlistService,
  ) {
    super(db);
  }

  @Get()
  @RequirePermission('appointment:view')
  @ApiContract({
    summary: 'Waitlist; with doctor and date, the entries that match a free slot',
    query: waitlistQuerySchema,
    response: waitlistListSchema,
  })
  list(@ZQuery(waitlistQuerySchema) q: z.infer<typeof waitlistQuerySchema>) {
    return this.tx((db) => this.waitlist.list(db, q));
  }

  @Post()
  @RequirePermission('appointment:book')
  @ApiContract({
    summary: 'Add a patient to the waitlist',
    body: createWaitlistSchema,
    response: waitlistEntrySchema,
    status: 201,
  })
  create(@ZBody(createWaitlistSchema) body: CreateWaitlistInput) {
    return this.tx((db, t) => this.waitlist.create(db, t, body));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('appointment:book')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Remove from the waitlist (reason required)',
    body: reasonBodySchema,
    response: waitlistEntrySchema,
  })
  cancel(
    @Param('id', uuid) id: string,
    @ZBody(reasonBodySchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.waitlist.cancel(db, t, id, version, body.reason));
  }
}

/** Public booking page API (no login; AP-10). Tokens travel in the body or a header, never in URLs. */
@ApiTags('Public booking')
@IdentityApi()
@Controller('api/v1/public/booking')
export class PublicBookingController {
  constructor(private readonly booking: PublicBookingService) {}

  @Public()
  @Get('manage')
  @ApiContract({
    summary: `Online booking from the manage link (header ${MANAGE_TOKEN_HEADER})`,
    response: publicAppointmentSchema,
  })
  view(@Headers(MANAGE_TOKEN_HEADER) token: string | undefined) {
    return this.booking.view(token);
  }

  @Public()
  @Post('manage/cancel')
  @HttpCode(200)
  @ApiContract({
    summary: 'Cancel from the manage link (within the cut-off)',
    body: publicCancelSchema,
    response: publicAppointmentSchema,
  })
  cancelManaged(
    @Headers(MANAGE_TOKEN_HEADER) token: string | undefined,
    @ZBody(publicCancelSchema) body: z.infer<typeof publicCancelSchema>,
  ) {
    return this.booking.cancel(token, body.reason);
  }

  @Public()
  @Get(':slug')
  @ApiContract({ summary: 'Branches and doctors open for online booking', response: publicBookingInfoSchema })
  info(@Param('slug') slug: string) {
    return this.booking.info(slug);
  }

  @Public()
  @Get(':slug/slots')
  @ApiContract({
    summary: 'Free and taken slots of a doctor on a day',
    query: publicSlotsQuerySchema,
    response: publicSlotsSchema,
  })
  slots(
    @Param('slug') slug: string,
    @ZQuery(publicSlotsQuerySchema) q: z.infer<typeof publicSlotsQuerySchema>,
  ) {
    return this.booking.slots(slug, q);
  }

  @Public()
  @Post(':slug/email-code')
  @HttpCode(202)
  @ApiContract({ summary: 'Email a 6-digit verification code', body: requestEmailCodeSchema, status: 202 })
  async requestCode(
    @Param('slug') slug: string,
    @ZBody(requestEmailCodeSchema) body: z.infer<typeof requestEmailCodeSchema>,
    @Req() req: Request,
  ) {
    await this.booking.requestCode(slug, body.email, req.ip);
    return { status: 'accepted' };
  }

  @Public()
  @Post(':slug/email-code/verify')
  @HttpCode(200)
  @ApiContract({
    summary: 'Check the code; returns a 30-minute booking token',
    body: confirmEmailCodeSchema,
    response: bookingTokenSchema,
  })
  verify(
    @Param('slug') slug: string,
    @ZBody(confirmEmailCodeSchema) body: z.infer<typeof confirmEmailCodeSchema>,
  ) {
    return this.booking.confirmCode(slug, body.email, body.code);
  }

  @Public()
  @Post(':slug/appointments')
  @ApiContract({
    summary: 'Book a slot online',
    body: publicBookSchema,
    response: publicBookResultSchema,
    status: 201,
  })
  book(@Param('slug') slug: string, @ZBody(publicBookSchema) body: PublicBookInput) {
    return this.booking.book(slug, body);
  }
}
