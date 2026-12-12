/** Public interface of the appointments module. */
export { AppointmentsModule } from './appointments.module';
export { AppointmentsService } from './application/appointments.service';
export { AppointmentJobs } from './application/jobs';
export { QueueService } from './application/queue.service';
export { SchedulingService, type BranchSettings } from './application/scheduling.service';
export { ScheduleSource } from './application/schedule-source';
export { VisitHooks, type VisitOpenRequest, type VisitPort } from './application/visit-hooks';
export type { QueueRow, AppointmentRow } from './infrastructure/schema';
export { localDate, zonedInstant, addDays } from './domain/rules';
