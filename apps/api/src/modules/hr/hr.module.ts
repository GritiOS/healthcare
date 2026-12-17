import { Module } from '@nestjs/common';
import { SettingsModule } from '../../platform/settings';
import {
  AttendanceController,
  EmployeeCredentialsController,
  EmployeesController,
  LeaveRequestsController,
  LeaveTypesController,
  MyHrController,
  PayComponentsController,
  PayrollAdjustmentsController,
  PayrollRunsController,
  PayslipsController,
  RostersController,
  ShiftsController,
} from './api/controllers';
import { AttendanceService } from './application/attendance.service';
import { EmployeesService } from './application/employees.service';
import { HrJobs } from './application/hr-jobs';
import { HrSource } from './application/hr-source';
import { LeaveService } from './application/leave.service';
import { PayrollService } from './application/payroll.service';
import { RostersService } from './application/rosters.service';

/**
 * HR (Phase 15D): employees on the one person record (HR-01) with credentials and expiry alerts, shifts and rosters,
 * attendance with biometric import, leave with balances and approval, and payroll with payslips (no statutory
 * deductions shipped, P15-1). Staff self-service under /me/hr.
 */
@Module({
  imports: [SettingsModule],
  controllers: [
    EmployeesController,
    EmployeeCredentialsController,
    ShiftsController,
    RostersController,
    AttendanceController,
    LeaveTypesController,
    LeaveRequestsController,
    PayComponentsController,
    PayrollRunsController,
    PayrollAdjustmentsController,
    PayslipsController,
    MyHrController,
  ],
  providers: [
    HrSource,
    EmployeesService,
    RostersService,
    AttendanceService,
    LeaveService,
    PayrollService,
    HrJobs,
  ],
  exports: [HrJobs],
})
export class HrModule {}
