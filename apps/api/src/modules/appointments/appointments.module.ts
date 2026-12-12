import { Module, OnModuleInit } from '@nestjs/common';
import { SettingsModule } from '../../platform/settings';
import { PatientLinkRegistry, PatientsModule } from '../patients';
import {
  AppointmentsController,
  LeavesController,
  PublicBookingController,
  QueueController,
  ScheduleController,
  WaitlistController,
} from './api/controllers';
import { AppointmentsService } from './application/appointments.service';
import { AppointmentJobs } from './application/jobs';
import { LeavesService } from './application/leaves.service';
import { AppointmentNotifier } from './application/notifier';
import { PublicBookingService } from './application/public-booking.service';
import { QueueService } from './application/queue.service';
import { ScheduleSource } from './application/schedule-source';
import { SchedulingService } from './application/scheduling.service';
import { VisitHooks } from './application/visit-hooks';
import { WaitlistService } from './application/waitlist.service';

/**
 * Appointments (Phase 08): scheduling service, booking, leave, tokens and queue, waitlist, appointment messages and
 * the public booking page API.
 */
@Module({
  imports: [SettingsModule, PatientsModule],
  controllers: [
    ScheduleController,
    AppointmentsController,
    QueueController,
    LeavesController,
    WaitlistController,
    PublicBookingController,
  ],
  providers: [
    ScheduleSource,
    SchedulingService,
    AppointmentNotifier,
    AppointmentsService,
    QueueService,
    LeavesService,
    WaitlistService,
    PublicBookingService,
    AppointmentJobs,
    VisitHooks,
  ],
  exports: [
    AppointmentsService,
    AppointmentJobs,
    QueueService,
    SchedulingService,
    ScheduleSource,
    VisitHooks,
  ],
})
export class AppointmentsModule implements OnModuleInit {
  constructor(private readonly links: PatientLinkRegistry) {}

  /** Merges move appointments, tokens and waitlist entries with the patient (PT-09). */
  onModuleInit(): void {
    this.links.register('appointments', { timelineResourceType: 'appointment' });
    this.links.register('queue_entries', { timelineResourceType: 'queue_entry' });
    this.links.register('waitlist_entries', { timelineResourceType: 'waitlist_entry' });
  }
}
