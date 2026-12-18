import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  attendanceDayQuerySchema,
  attendanceDaySchema,
  attendanceEntrySchema,
  attendanceImportResultSchema,
  attendanceImportSchema,
  attendanceInputSchema,
  attendanceMonthQuerySchema,
  attendanceMonthSchema,
  createEmployeeSchema,
  credentialInputSchema,
  credentialListSchema,
  credentialSchema,
  employeeDetailSchema,
  employeeLeavingSchema,
  employeeListQuerySchema,
  employeeListSchema,
  employeeSchema,
  expiringCredentialsQuerySchema,
  leaveAdjustmentInputSchema,
  leaveBalanceQuerySchema,
  leaveBalancesSchema,
  leaveCancelSchema,
  leaveDecisionSchema,
  leaveRejectSchema,
  leaveRequestInputSchema,
  leaveRequestListQuerySchema,
  leaveRequestListSchema,
  leaveRequestSchema,
  leaveTypeInputSchema,
  leaveTypeListSchema,
  leaveTypeSchema,
  linkEmployeeSchema,
  myAttendanceQuerySchema,
  myAttendanceSchema,
  myEmployeeSchema,
  myLeaveSchema,
  myPayslipsSchema,
  myRosterQuerySchema,
  myRosterSchema,
  ownLeaveRequestInputSchema,
  payComponentInputSchema,
  payComponentListSchema,
  payComponentSchema,
  payrollAdjustmentInputSchema,
  payrollCancelSchema,
  payrollRunDetailSchema,
  payrollRunInputSchema,
  payrollRunListQuerySchema,
  payrollRunListSchema,
  payslipSchema,
  payStructureSchema,
  putPayStructureSchema,
  putRosterSchema,
  rosterQuerySchema,
  rosterResultSchema,
  rosterSchema,
  shiftInputSchema,
  shiftListQuerySchema,
  shiftListSchema,
  shiftSchema,
  updateAttendanceSchema,
  updateCredentialSchema,
  updateEmployeeSchema,
  updateLeaveTypeSchema,
  updatePayComponentSchema,
  updateShiftSchema,
} from '@hms/contracts';
import type { Response } from 'express';
import { z } from 'zod';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { ApiContract, IfMatchVersion, ZBody, ZQuery } from '../../../platform/http';
import { AllowWhenReadOnly } from '../../../platform/tenancy';
import { AttendanceService } from '../application/attendance.service';
import { EmployeesService } from '../application/employees.service';
import { LeaveService } from '../application/leave.service';
import { PayrollService } from '../application/payroll.service';
import { RostersService } from '../application/rosters.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });
type In<T extends z.ZodType> = z.infer<T>;

const sendPdf = (res: Response, file: { bytes: Buffer; fileName: string }) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.fileName)}`);
  res.setHeader('Cache-Control', 'no-store');
  return new StreamableFile(file.bytes);
};

/**
 * Runs in a tenant transaction after checking the HR entitlement (R15-60). In the read-only subscription state,
 * self-service, attendance and leave stay open; the employee master, set-up and payroll do not.
 */
abstract class HrController {
  constructor(
    protected readonly db: DatabaseService,
    protected readonly entitlements: EntitlementService,
  ) {}
  protected tx<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, async (db) => {
      await this.entitlements.assertFeature(db, tenantId, 'module.hr');
      return fn(db, tenantId);
    });
  }
}

// ------------------------------------------------------------------------------------------------ employees
@ApiTags('HR')
@TenantApi()
@Controller('api/v1/employees')
export class EmployeesController extends HrController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly employees: EmployeesService,
    private readonly leave: LeaveService,
    private readonly payroll: PayrollService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('employee:view')
  @ApiContract({
    summary: 'Employees (R15-60)',
    query: employeeListQuerySchema,
    response: employeeListSchema,
  })
  list(@ZQuery(employeeListQuerySchema) q: In<typeof employeeListQuerySchema>) {
    return this.tx((db) => this.employees.list(db, q));
  }

  @Post()
  @RequirePermission('employee:manage')
  @ApiContract({
    summary: 'Add an employee: a staff user, or a person without a login (HR-01)',
    body: createEmployeeSchema,
    response: employeeSchema,
    status: 201,
  })
  create(@ZBody(createEmployeeSchema) body: In<typeof createEmployeeSchema>) {
    return this.tx((db, t) => this.employees.create(db, t, body));
  }

  @Get(':id')
  @RequirePermission('employee:view')
  @ApiContract({ summary: 'Employee with credentials', response: employeeDetailSchema })
  get(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.employees.get(db, t, id));
  }

  @Patch(':id')
  @RequirePermission('employee:manage')
  @ApiContract({ summary: 'Change an employee', body: updateEmployeeSchema, response: employeeSchema })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateEmployeeSchema) body: In<typeof updateEmployeeSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.employees.update(db, t, id, version, body));
  }

  @Post(':id/leaving')
  @HttpCode(200)
  @RequirePermission('employee:manage')
  @ApiContract({
    summary: 'Record that an employee left (the login is not suspended)',
    body: employeeLeavingSchema,
    response: employeeSchema,
  })
  leaving(
    @Param('id', uuid) id: string,
    @ZBody(employeeLeavingSchema) body: In<typeof employeeLeavingSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.employees.leave(db, t, id, version, body));
  }

  @Post(':id/link')
  @HttpCode(200)
  @RequirePermission('employee:manage')
  @ApiContract({
    summary: 'Link a staff login to an employee who had none',
    body: linkEmployeeSchema,
    response: employeeSchema,
  })
  link(
    @Param('id', uuid) id: string,
    @ZBody(linkEmployeeSchema) body: In<typeof linkEmployeeSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.employees.link(db, t, id, version, body.membershipId));
  }

  @Post(':id/credentials')
  @RequirePermission('employee:manage')
  @ApiContract({
    summary: 'Add a registration, licence or certification (R15-61)',
    body: credentialInputSchema,
    response: credentialSchema,
    status: 201,
  })
  addCredential(
    @Param('id', uuid) id: string,
    @ZBody(credentialInputSchema) body: In<typeof credentialInputSchema>,
  ) {
    return this.tx((db, t) => this.employees.addCredential(db, t, id, body));
  }

  @Get(':id/leave-balances')
  @RequirePermission('employee:view')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Leave balances of an employee for a calendar year (R15-64)',
    query: leaveBalanceQuerySchema,
    response: leaveBalancesSchema,
  })
  balances(
    @Param('id', uuid) id: string,
    @ZQuery(leaveBalanceQuerySchema) q: In<typeof leaveBalanceQuerySchema>,
  ) {
    return this.tx((db, t) => this.leave.balances(db, t, id, q.year));
  }

  @Post(':id/leave-adjustments')
  @RequirePermission('attendance:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Add or take away leave days for a year (opening balance, correction)',
    body: leaveAdjustmentInputSchema,
    response: leaveBalancesSchema,
    status: 201,
  })
  adjustLeave(
    @Param('id', uuid) id: string,
    @ZBody(leaveAdjustmentInputSchema) body: In<typeof leaveAdjustmentInputSchema>,
  ) {
    return this.tx((db, t) => this.leave.adjust(db, t, id, body));
  }

  @Get(':id/pay')
  @RequirePermission('payroll:view')
  @ApiContract({ summary: "An employee's pay structure (R15-65)", response: payStructureSchema })
  pay(@Param('id', uuid) id: string) {
    return this.tx((db) => this.payroll.structure(db, id));
  }

  @Put(':id/pay')
  @RequirePermission('payroll:manage')
  @ApiContract({
    summary: "Set an employee's pay structure; components left out stop",
    body: putPayStructureSchema,
    response: payStructureSchema,
  })
  putPay(
    @Param('id', uuid) id: string,
    @ZBody(putPayStructureSchema) body: In<typeof putPayStructureSchema>,
  ) {
    return this.tx((db, t) => this.payroll.putStructure(db, t, id, body));
  }
}

@ApiTags('HR')
@TenantApi()
@Controller('api/v1/employee-credentials')
export class EmployeeCredentialsController extends HrController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly employees: EmployeesService,
  ) {
    super(db, entitlements);
  }

  @Get('expiring')
  @RequirePermission('employee:view')
  @ApiContract({
    summary: 'Credentials expired or expiring within the alert window (R15-61)',
    query: expiringCredentialsQuerySchema,
    response: credentialListSchema,
  })
  expiring(@ZQuery(expiringCredentialsQuerySchema) q: In<typeof expiringCredentialsQuerySchema>) {
    return this.tx((db, t) => this.employees.expiring(db, t, q.branchId));
  }

  @Patch(':id')
  @RequirePermission('employee:manage')
  @ApiContract({
    summary: 'Change, renew or deactivate a credential',
    body: updateCredentialSchema,
    response: credentialSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateCredentialSchema) body: In<typeof updateCredentialSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.employees.updateCredential(db, t, id, version, body));
  }
}

// ------------------------------------------------------------------------------------------------ shifts and rosters
@ApiTags('HR')
@TenantApi()
@Controller('api/v1/shifts')
export class ShiftsController extends HrController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly rosters: RostersService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('roster:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Shifts of a branch (R15-62)',
    query: shiftListQuerySchema,
    response: shiftListSchema,
  })
  list(@ZQuery(shiftListQuerySchema) q: In<typeof shiftListQuerySchema>) {
    return this.tx((db) => this.rosters.listShifts(db, q.branchId));
  }

  @Post()
  @RequirePermission('hr:configure')
  @ApiContract({ summary: 'Add a shift', body: shiftInputSchema, response: shiftSchema, status: 201 })
  create(@ZBody(shiftInputSchema) body: In<typeof shiftInputSchema>) {
    return this.tx((db, t) => this.rosters.createShift(db, t, body));
  }

  @Patch(':id')
  @RequirePermission('hr:configure')
  @ApiContract({ summary: 'Change or deactivate a shift', body: updateShiftSchema, response: shiftSchema })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateShiftSchema) body: In<typeof updateShiftSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.rosters.updateShift(db, t, id, version, body));
  }
}

@ApiTags('HR')
@TenantApi()
@Controller('api/v1/rosters')
export class RostersController extends HrController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly rosters: RostersService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('roster:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Roster of a branch or department for up to six weeks (R15-62)',
    query: rosterQuerySchema,
    response: rosterSchema,
  })
  get(@ZQuery(rosterQuerySchema) q: In<typeof rosterQuerySchema>) {
    return this.tx((db) => this.rosters.roster(db, q));
  }

  @Put()
  @RequirePermission('roster:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Save roster cells: a shift, a weekly off, or cleared',
    body: putRosterSchema,
    response: rosterResultSchema,
  })
  put(@ZBody(putRosterSchema) body: In<typeof putRosterSchema>) {
    return this.tx((db, t) => this.rosters.put(db, t, body));
  }
}

// ------------------------------------------------------------------------------------------------ attendance
@ApiTags('HR')
@TenantApi()
@Controller('api/v1/attendance')
export class AttendanceController extends HrController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly attendance: AttendanceService,
  ) {
    super(db, entitlements);
  }

  @Get('day')
  @RequirePermission('attendance:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Attendance sheet for a day with roster and approved leave (R15-63)',
    query: attendanceDayQuerySchema,
    response: attendanceDaySchema,
  })
  day(@ZQuery(attendanceDayQuerySchema) q: In<typeof attendanceDayQuerySchema>) {
    return this.tx((db, t) => this.attendance.day(db, t, q));
  }

  @Get('month')
  @RequirePermission('attendance:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Attendance counts per employee for a month',
    query: attendanceMonthQuerySchema,
    response: attendanceMonthSchema,
  })
  month(@ZQuery(attendanceMonthQuerySchema) q: In<typeof attendanceMonthQuerySchema>) {
    return this.tx((db, t) => this.attendance.month(db, t, q));
  }

  @Post()
  @RequirePermission('attendance:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Mark attendance for an employee and day',
    body: attendanceInputSchema,
    response: attendanceEntrySchema,
    status: 201,
  })
  create(@ZBody(attendanceInputSchema) body: In<typeof attendanceInputSchema>) {
    return this.tx((db, t) => this.attendance.create(db, t, body));
  }

  @Post('import')
  @HttpCode(200)
  @RequirePermission('attendance:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Import attendance from a biometric or spreadsheet export (CSV; all rows or none)',
    body: attendanceImportSchema,
    response: attendanceImportResultSchema,
  })
  import(@ZBody(attendanceImportSchema) body: In<typeof attendanceImportSchema>) {
    return this.tx((db, t) => this.attendance.import(db, t, body));
  }

  @Patch(':id')
  @RequirePermission('attendance:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Correct an attendance entry (until the month’s payroll is approved)',
    body: updateAttendanceSchema,
    response: attendanceEntrySchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateAttendanceSchema) body: In<typeof updateAttendanceSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.attendance.update(db, t, id, version, body));
  }
}

// ------------------------------------------------------------------------------------------------ leave
@ApiTags('HR')
@TenantApi()
@Controller('api/v1/leave-types')
export class LeaveTypesController extends HrController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly leave: LeaveService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('hr:self')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Leave types (R15-64)', response: leaveTypeListSchema })
  list() {
    return this.tx((db) => this.leave.types(db));
  }

  @Post()
  @RequirePermission('hr:configure')
  @ApiContract({
    summary: 'Add a leave type',
    body: leaveTypeInputSchema,
    response: leaveTypeSchema,
    status: 201,
  })
  create(@ZBody(leaveTypeInputSchema) body: In<typeof leaveTypeInputSchema>) {
    return this.tx((db, t) => this.leave.createType(db, t, body));
  }

  @Patch(':id')
  @RequirePermission('hr:configure')
  @ApiContract({
    summary: 'Change or deactivate a leave type',
    body: updateLeaveTypeSchema,
    response: leaveTypeSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateLeaveTypeSchema) body: In<typeof updateLeaveTypeSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.leave.updateType(db, t, id, version, body));
  }
}

@ApiTags('HR')
@TenantApi()
@Controller('api/v1/leave-requests')
export class LeaveRequestsController extends HrController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly leave: LeaveService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('hr:self')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Leave requests the caller may decide (R15-64)',
    query: leaveRequestListQuerySchema,
    response: leaveRequestListSchema,
  })
  list(@ZQuery(leaveRequestListQuerySchema) q: In<typeof leaveRequestListQuerySchema>) {
    return this.tx((db) => this.leave.list(db, q));
  }

  @Post()
  @RequirePermission('attendance:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Enter a leave request for an employee',
    body: leaveRequestInputSchema,
    response: leaveRequestSchema,
    status: 201,
  })
  create(@ZBody(leaveRequestInputSchema) body: In<typeof leaveRequestInputSchema>) {
    return this.tx((db, t) => this.leave.create(db, t, body));
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission('hr:self')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Approve a leave request: a leave approver over the employee, or their reporting manager (M6)',
    body: leaveDecisionSchema,
    response: leaveRequestSchema,
  })
  approve(
    @Param('id', uuid) id: string,
    @ZBody(leaveDecisionSchema) body: In<typeof leaveDecisionSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.leave.approve(db, t, id, version, body.note));
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermission('hr:self')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Reject a leave request', body: leaveRejectSchema, response: leaveRequestSchema })
  reject(
    @Param('id', uuid) id: string,
    @ZBody(leaveRejectSchema) body: In<typeof leaveRejectSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.leave.reject(db, t, id, version, body.note));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('hr:self')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Cancel a pending or approved request (not in an approved payroll month)',
    body: leaveCancelSchema,
    response: leaveRequestSchema,
  })
  cancel(
    @Param('id', uuid) id: string,
    @ZBody(leaveCancelSchema) body: In<typeof leaveCancelSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.leave.cancel(db, t, id, version, body.note));
  }
}

// ------------------------------------------------------------------------------------------------ payroll
@ApiTags('HR')
@TenantApi()
@Controller('api/v1/pay-components')
export class PayComponentsController extends HrController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly payroll: PayrollService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('payroll:view')
  @ApiContract({
    summary: 'Pay components (R15-65; no statutory components are shipped)',
    response: payComponentListSchema,
  })
  list() {
    return this.tx((db) => this.payroll.components(db));
  }

  @Post()
  @RequirePermission('hr:configure')
  @ApiContract({
    summary: 'Add a pay component',
    body: payComponentInputSchema,
    response: payComponentSchema,
    status: 201,
  })
  create(@ZBody(payComponentInputSchema) body: In<typeof payComponentInputSchema>) {
    return this.tx((db, t) => this.payroll.createComponent(db, t, body));
  }

  @Patch(':id')
  @RequirePermission('hr:configure')
  @ApiContract({
    summary: 'Change or deactivate a pay component',
    body: updatePayComponentSchema,
    response: payComponentSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updatePayComponentSchema) body: In<typeof updatePayComponentSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.payroll.updateComponent(db, t, id, version, body));
  }
}

@ApiTags('HR')
@TenantApi()
@Controller('api/v1/payroll-runs')
export class PayrollRunsController extends HrController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly payroll: PayrollService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('payroll:view')
  @ApiContract({
    summary: 'Payroll runs of a branch',
    query: payrollRunListQuerySchema,
    response: payrollRunListSchema,
  })
  list(@ZQuery(payrollRunListQuerySchema) q: In<typeof payrollRunListQuerySchema>) {
    return this.tx((db) => this.payroll.runs(db, q));
  }

  @Post()
  @RequirePermission('payroll:manage')
  @ApiContract({
    summary: 'Run payroll for a branch and month (R15-65)',
    body: payrollRunInputSchema,
    response: payrollRunDetailSchema,
    status: 201,
  })
  create(@ZBody(payrollRunInputSchema) body: In<typeof payrollRunInputSchema>) {
    return this.tx((db, t) => this.payroll.create(db, t, body));
  }

  @Get(':id')
  @RequirePermission('payroll:view')
  @ApiContract({ summary: 'Payroll run with payslips and adjustments', response: payrollRunDetailSchema })
  get(@Param('id', uuid) id: string) {
    return this.tx((db) => this.payroll.detail(db, id));
  }

  @Post(':id/recalculate')
  @HttpCode(200)
  @RequirePermission('payroll:manage')
  @ApiContract({ summary: 'Work out a draft run again', response: payrollRunDetailSchema })
  recalculate(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.payroll.recalculate(db, t, id, version));
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission('payroll:approve')
  @ApiContract({
    summary: 'Approve a run: payslips become final and the month closes (HR-02)',
    response: payrollRunDetailSchema,
  })
  approve(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.payroll.approve(db, t, id, version));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('payroll:manage')
  @ApiContract({ summary: 'Cancel a draft run', body: payrollCancelSchema, response: payrollRunDetailSchema })
  cancel(
    @Param('id', uuid) id: string,
    @ZBody(payrollCancelSchema) body: In<typeof payrollCancelSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.payroll.cancel(db, t, id, version, body.reason));
  }

  @Post(':id/adjustments')
  @RequirePermission('payroll:manage')
  @ApiContract({
    summary: 'Add an arrear or recovery to a draft run',
    body: payrollAdjustmentInputSchema,
    response: payrollRunDetailSchema,
    status: 201,
  })
  addAdjustment(
    @Param('id', uuid) id: string,
    @ZBody(payrollAdjustmentInputSchema) body: In<typeof payrollAdjustmentInputSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.payroll.addAdjustment(db, t, id, version, body));
  }
}

@ApiTags('HR')
@TenantApi()
@Controller('api/v1/payroll-adjustments')
export class PayrollAdjustmentsController extends HrController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly payroll: PayrollService,
  ) {
    super(db, entitlements);
  }

  @Post(':id/remove')
  @HttpCode(200)
  @RequirePermission('payroll:manage')
  @ApiContract({
    summary: 'Remove an adjustment from a draft run (If-Match: the run version)',
    response: payrollRunDetailSchema,
  })
  remove(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.payroll.removeAdjustment(db, t, id, version));
  }
}

@ApiTags('HR')
@TenantApi()
@Controller('api/v1/payslips')
export class PayslipsController extends HrController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly payroll: PayrollService,
  ) {
    super(db, entitlements);
  }

  @Get(':id')
  @RequirePermission('payroll:view')
  @ApiContract({ summary: 'Payslip', response: payslipSchema })
  get(@Param('id', uuid) id: string) {
    return this.tx((db) => this.payroll.payslip(db, id));
  }

  @Get(':id/pdf')
  @RequirePermission('payroll:view')
  @ApiContract({ summary: 'Payslip PDF (printing is logged)' })
  async pdf(@Param('id', uuid) id: string, @Res({ passthrough: true }) res: Response) {
    return sendPdf(res, await this.tx((db, t) => this.payroll.pdfFor(db, t, id, false)));
  }
}

// ------------------------------------------------------------------------------------------------ self-service
@ApiTags('HR')
@TenantApi()
@Controller('api/v1/me/hr')
export class MyHrController extends HrController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly employees: EmployeesService,
    private readonly rosters: RostersService,
    private readonly attendance: AttendanceService,
    private readonly leave: LeaveService,
    private readonly payroll: PayrollService,
  ) {
    super(db, entitlements);
  }

  @Get('employee')
  @RequirePermission('hr:self')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'My employee record and credentials', response: myEmployeeSchema })
  employee() {
    return this.tx(async (db, t) => {
      const me = await this.employees.mine(db);
      if (!me) return { employee: null, credentials: [] };
      return {
        employee: (await this.employees.describe(db, [me]))[0]!,
        credentials: await this.employees.credentials(db, t, me),
      };
    });
  }

  @Get('roster')
  @RequirePermission('hr:self')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'My roster', query: myRosterQuerySchema, response: myRosterSchema })
  roster(@ZQuery(myRosterQuerySchema) q: In<typeof myRosterQuerySchema>) {
    return this.tx((db) => this.rosters.mine(db, q));
  }

  @Get('attendance')
  @RequirePermission('hr:self')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'My attendance for a month',
    query: myAttendanceQuerySchema,
    response: myAttendanceSchema,
  })
  myAttendance(@ZQuery(myAttendanceQuerySchema) q: In<typeof myAttendanceQuerySchema>) {
    return this.tx((db, t) => this.attendance.mine(db, t, q));
  }

  @Get('leave')
  @RequirePermission('hr:self')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'My leave balances and requests',
    query: leaveBalanceQuerySchema,
    response: myLeaveSchema,
  })
  myLeave(@ZQuery(leaveBalanceQuerySchema) q: In<typeof leaveBalanceQuerySchema>) {
    return this.tx((db, t) => this.leave.mine(db, t, q.year));
  }

  @Post('leave-requests')
  @RequirePermission('hr:self')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Request leave',
    body: ownLeaveRequestInputSchema,
    response: leaveRequestSchema,
    status: 201,
  })
  requestLeave(@ZBody(ownLeaveRequestInputSchema) body: In<typeof ownLeaveRequestInputSchema>) {
    return this.tx((db, t) => this.leave.requestOwn(db, t, body));
  }

  @Post('leave-requests/:id/cancel')
  @HttpCode(200)
  @RequirePermission('hr:self')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Cancel my leave request', response: leaveRequestSchema })
  cancelLeave(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.leave.cancelOwn(db, t, id, version));
  }

  @Get('payslips')
  @RequirePermission('hr:self')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'My payslips of approved runs (HR-03)', response: myPayslipsSchema })
  payslips() {
    return this.tx((db) => this.payroll.myPayslips(db));
  }

  @Get('payslips/:id')
  @RequirePermission('hr:self')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'My payslip', response: payslipSchema })
  payslip(@Param('id', uuid) id: string) {
    return this.tx((db) => this.payroll.myPayslip(db, id));
  }

  @Get('payslips/:id/pdf')
  @RequirePermission('hr:self')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'My payslip PDF' })
  async payslipPdf(@Param('id', uuid) id: string, @Res({ passthrough: true }) res: Response) {
    return sendPdf(res, await this.tx((db, t) => this.payroll.pdfFor(db, t, id, true)));
  }
}
