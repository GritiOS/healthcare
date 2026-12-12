import { z } from 'zod';
import { emailSchema, pageSchema, reasonSchema } from './common';
import { COMMUNICATION_CHANNELS, mobileSchema } from './patients';

/**
 * Appointments, doctor leave, tokens and queue, waitlist, notifications and the public booking page
 * (Phase 08, docs/phases/PHASE_08_APPOINTMENTS.md). Times are ISO 8601 instants; dates are calendar dates in the
 * branch time zone.
 */

const isoDate = z.iso.date();
const instant = z.iso.datetime({ offset: true });
const text = (max: number) => z.string().trim().min(1).max(max);

export const APPOINTMENT_STATUSES = [
  'requested',
  'booked',
  'checked_in',
  'fulfilled',
  'cancelled',
  'no_show',
  'rescheduled',
] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];
/** Statuses that take a place in a slot (AP-01). */
export const ACTIVE_APPOINTMENT_STATUSES = ['requested', 'booked', 'checked_in'] as const;
export const APPOINTMENT_SOURCES = ['desk', 'phone', 'online'] as const;

const overbookSchema = z.object({ reason: reasonSchema });

// ------------------------------------------------------------------------------------------------ schedule
export const scheduleDayQuerySchema = z.object({
  branchId: z.uuid(),
  date: isoDate,
  doctorId: z.uuid().optional(),
});
export const slotSchema = z.object({
  startsAt: z.string(),
  endsAt: z.string(),
  capacity: z.number().int(),
  booked: z.number().int(),
  available: z.boolean(),
  /** Set when the slot cannot be booked: in the past, leave or block. */
  unavailableReason: z.enum(['past', 'leave', 'block']).nullable(),
});
export type Slot = z.infer<typeof slotSchema>;
export const scheduleDaySchema = z.object({
  date: z.string(),
  timeZone: z.string(),
  holiday: z.object({ name: z.string() }).nullable(),
  doctors: z.array(
    z.object({
      doctorId: z.string(),
      name: z.string(),
      sessions: z.array(
        z.object({
          startsAt: z.string(),
          endsAt: z.string(),
          overbookLimit: z.number(),
          overbooked: z.number(),
        }),
      ),
      leaves: z.array(
        z.object({
          id: z.string(),
          kind: z.enum(['leave', 'block']),
          startsAt: z.string(),
          endsAt: z.string(),
          reason: z.string(),
        }),
      ),
      slots: z.array(slotSchema),
    }),
  ),
});
export type ScheduleDay = z.infer<typeof scheduleDaySchema>;

// ------------------------------------------------------------------------------------------------ appointments
export const bookAppointmentSchema = z.object({
  branchId: z.uuid(),
  doctorId: z.uuid(),
  patientId: z.uuid(),
  startsAt: instant,
  visitTypeId: z.uuid().optional(),
  source: z.enum(['desk', 'phone']).default('desk'),
  notes: text(1000).optional(),
  /** Book beyond the slot capacity (AP-01). */
  overbook: overbookSchema.optional(),
  /** Close this waitlist entry with the new appointment. */
  waitlistEntryId: z.uuid().optional(),
});
export type BookAppointmentInput = z.infer<typeof bookAppointmentSchema>;

export const rescheduleAppointmentSchema = z.object({
  startsAt: instant,
  doctorId: z.uuid().optional(),
  overbook: overbookSchema.optional(),
});
export type RescheduleAppointmentInput = z.infer<typeof rescheduleAppointmentSchema>;

export const updateAppointmentSchema = z
  .strictObject({ notes: text(1000).nullable(), visitTypeId: z.uuid().nullable() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');

export const checkInSchema = z.object({
  priority: z.object({ reason: reasonSchema }).optional(),
  /** Reason for the visit, shown to the doctor (Phase 09). */
  reason: text(500).optional(),
});
export const linkPatientSchema = z.object({ patientId: z.uuid() });

export const appointmentListQuerySchema = z
  .object({
    branchId: z.uuid().optional(),
    doctorId: z.uuid().optional(),
    patientId: z.uuid().optional(),
    from: instant.optional(),
    to: instant.optional(),
    status: z.enum(APPOINTMENT_STATUSES).optional(),
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(100),
  })
  .refine((q) => q.branchId || q.patientId, 'Give a branch or a patient.');
export type AppointmentListQuery = z.infer<typeof appointmentListQuerySchema>;

const ref = z.object({ id: z.string(), name: z.string() });
export const appointmentSchema = z.object({
  id: z.string(),
  number: z.string(),
  status: z.enum(APPOINTMENT_STATUSES),
  source: z.enum(APPOINTMENT_SOURCES),
  hospitalId: z.string(),
  branch: ref,
  doctor: ref,
  visitType: ref.nullable(),
  patient: z
    .object({ id: z.string(), name: z.string(), uhid: z.string(), mobile: z.string().nullable() })
    .nullable(),
  requester: z
    .object({
      name: z.string(),
      sex: z.string().nullable(),
      birthYear: z.number().nullable(),
      mobile: z.string().nullable(),
      email: z.string(),
    })
    .nullable(),
  startsAt: z.string(),
  endsAt: z.string(),
  overbooked: z.boolean(),
  overbookReason: z.string().nullable(),
  notes: z.string().nullable(),
  rescheduledFromId: z.string().nullable(),
  rescheduledToId: z.string().nullable(),
  cancelReason: z.string().nullable(),
  cancelledByPatient: z.boolean(),
  cancelledAt: z.string().nullable(),
  confirmedAt: z.string().nullable(),
  checkedInAt: z.string().nullable(),
  noShowAt: z.string().nullable(),
  token: z.object({ id: z.string(), number: z.number(), status: z.string() }).nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  version: z.number().int(),
});
export type Appointment = z.infer<typeof appointmentSchema>;
export const appointmentListSchema = z.object({ data: z.array(appointmentSchema), page: pageSchema });

// ------------------------------------------------------------------------------------------------ leave
export const createLeaveSchema = z.object({
  doctorId: z.uuid(),
  /** Leave everywhere when omitted. */
  branchId: z.uuid().optional(),
  kind: z.enum(['leave', 'block']),
  startsAt: instant,
  endsAt: instant,
  reason: reasonSchema,
});
export type CreateLeaveInput = z.infer<typeof createLeaveSchema>;
export const leaveListQuerySchema = z.object({
  doctorId: z.uuid().optional(),
  branchId: z.uuid().optional(),
  from: instant.optional(),
  to: instant.optional(),
  includeCancelled: z.coerce.boolean().default(false),
});
export const leaveSchema = z.object({
  id: z.string(),
  doctor: ref,
  branch: ref.nullable(),
  kind: z.enum(['leave', 'block']),
  startsAt: z.string(),
  endsAt: z.string(),
  reason: z.string(),
  status: z.enum(['active', 'cancelled']),
  createdAt: z.string(),
  version: z.number().int(),
});
export type Leave = z.infer<typeof leaveSchema>;
export const leaveListSchema = z.object({ data: z.array(leaveSchema) });
export const leaveWithAffectedSchema = z.object({
  leave: leaveSchema,
  /** AP-05: appointments inside the leave; nothing was cancelled. */
  affected: z.array(appointmentSchema),
});

// ------------------------------------------------------------------------------------------------ queue
export const queueQuerySchema = z.object({
  branchId: z.uuid(),
  date: isoDate.optional(),
  doctorId: z.uuid().optional(),
});
export const walkInSchema = z.object({
  branchId: z.uuid(),
  doctorId: z.uuid(),
  patientId: z.uuid(),
  priority: z.object({ reason: reasonSchema }).optional(),
  /** Visit type for the consultation fee and follow-up window (Phase 09). */
  visitTypeId: z.uuid().optional(),
  reason: text(500).optional(),
});
export type WalkInInput = z.infer<typeof walkInSchema>;
export const QUEUE_STATUSES = ['waiting', 'called', 'completed', 'left', 'transferred'] as const;
export const queueEntrySchema = z.object({
  id: z.string(),
  token: z.number().int(),
  serviceDate: z.string(),
  branchId: z.string(),
  doctor: ref,
  patient: z.object({ id: z.string(), name: z.string(), uhid: z.string() }),
  appointmentId: z.string().nullable(),
  appointmentStartsAt: z.string().nullable(),
  source: z.enum(['appointment', 'walk_in', 'referral', 'transfer']),
  /** The visit (Phase 09); null for tokens issued before visits existed. */
  encounterId: z.string().nullable(),
  priority: z.boolean(),
  priorityReason: z.string().nullable(),
  status: z.enum(QUEUE_STATUSES),
  position: z.number().int().nullable(),
  checkedInAt: z.string(),
  calledAt: z.string().nullable(),
  callCount: z.number().int(),
  completedAt: z.string().nullable(),
  version: z.number().int(),
});
export type QueueEntry = z.infer<typeof queueEntrySchema>;
export const queueSchema = z.object({
  date: z.string(),
  order: z.enum(['arrival', 'appointments_first']),
  data: z.array(queueEntrySchema),
});

// ------------------------------------------------------------------------------------------------ waitlist
export const createWaitlistSchema = z
  .object({
    branchId: z.uuid(),
    doctorId: z.uuid().optional(),
    departmentId: z.uuid().optional(),
    patientId: z.uuid(),
    earliestDate: isoDate,
    latestDate: isoDate,
    notes: text(1000).optional(),
  })
  .refine((w) => w.doctorId || w.departmentId, {
    path: ['doctorId'],
    message: 'Choose a doctor or a department.',
  })
  .refine((w) => w.latestDate >= w.earliestDate, {
    path: ['latestDate'],
    message: 'The last date must not be before the first date.',
  });
export type CreateWaitlistInput = z.infer<typeof createWaitlistSchema>;
export const waitlistQuerySchema = z.object({
  branchId: z.uuid(),
  status: z.enum(['waiting', 'booked', 'cancelled']).default('waiting'),
  doctorId: z.uuid().optional(),
  /** Only entries that accept this date (and this doctor or the doctor's departments). */
  date: isoDate.optional(),
});
export const waitlistEntrySchema = z.object({
  id: z.string(),
  branchId: z.string(),
  doctor: ref.nullable(),
  department: ref.nullable(),
  patient: z.object({ id: z.string(), name: z.string(), uhid: z.string(), mobile: z.string().nullable() }),
  earliestDate: z.string(),
  latestDate: z.string(),
  notes: z.string().nullable(),
  status: z.enum(['waiting', 'booked', 'cancelled']),
  appointmentId: z.string().nullable(),
  closeReason: z.string().nullable(),
  createdAt: z.string(),
  version: z.number().int(),
});
export type WaitlistEntry = z.infer<typeof waitlistEntrySchema>;
export const waitlistListSchema = z.object({ data: z.array(waitlistEntrySchema) });

// ------------------------------------------------------------------------------------------------ notifications
export const NOTIFICATION_STATUSES = ['pending', 'sent', 'failed', 'skipped', 'cancelled'] as const;
export const notificationListQuerySchema = z.object({
  status: z.enum(NOTIFICATION_STATUSES).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export const notificationSchema = z.object({
  id: z.string(),
  channel: z.enum(COMMUNICATION_CHANNELS),
  template: z.string(),
  /** Masked address, e.g. r***@example.com. */
  recipient: z.string(),
  resourceType: z.string(),
  resourceId: z.string(),
  scheduledFor: z.string(),
  status: z.enum(NOTIFICATION_STATUSES),
  skipReason: z.string().nullable(),
  attempts: z.number().int(),
  lastError: z.string().nullable(),
  sentAt: z.string().nullable(),
  createdAt: z.string(),
});
export const notificationListSchema = z.object({ data: z.array(notificationSchema), page: pageSchema });

// ------------------------------------------------------------------------------------------------ public booking
export const publicBookingInfoSchema = z.object({
  organization: z.object({ name: z.string() }),
  branches: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      hospitalName: z.string(),
      address: z.string().nullable(),
      maxDaysAhead: z.number().int(),
    }),
  ),
  doctors: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      specialties: z.array(z.string()),
      branchIds: z.array(z.string()),
    }),
  ),
});
export type PublicBookingInfo = z.infer<typeof publicBookingInfoSchema>;
export const publicSlotsQuerySchema = z.object({ branchId: z.uuid(), doctorId: z.uuid(), date: isoDate });
export const publicSlotsSchema = z.object({
  timeZone: z.string(),
  slots: z.array(z.object({ startsAt: z.string(), available: z.boolean() })),
});
export const requestEmailCodeSchema = z.object({ email: emailSchema });
export const confirmEmailCodeSchema = z.object({
  email: emailSchema,
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit code.'),
});
export const bookingTokenSchema = z.object({ bookingToken: z.string(), expiresIn: z.number() });
export const publicBookSchema = z.object({
  bookingToken: z.string().min(10).max(2000),
  branchId: z.uuid(),
  doctorId: z.uuid(),
  startsAt: instant,
  name: text(200),
  sex: z.enum(['male', 'female', 'other']),
  birthYear: z
    .number()
    .int()
    .min(1900)
    .refine((y) => y <= new Date().getFullYear(), 'Birth year cannot be in the future.'),
  mobile: mobileSchema.optional(),
  notes: text(500).optional(),
});
export type PublicBookInput = z.infer<typeof publicBookSchema>;
export const publicAppointmentSchema = z.object({
  number: z.string(),
  status: z.enum(APPOINTMENT_STATUSES),
  organizationName: z.string(),
  branchName: z.string(),
  branchAddress: z.string().nullable(),
  doctorName: z.string(),
  startsAt: z.string(),
  timeZone: z.string(),
  name: z.string(),
  canCancel: z.boolean(),
});
export type PublicAppointment = z.infer<typeof publicAppointmentSchema>;
export const publicBookResultSchema = publicAppointmentSchema.extend({ manageToken: z.string() });
export const publicCancelSchema = z.object({ reason: text(500).optional() });
/** The organization's public booking page, for staff to share (R8-2). */
export const onlineBookingLinkSchema = z.object({
  url: z.string(),
  /** False when the plan does not include online booking. */
  featureEnabled: z.boolean(),
});
/** Header that carries the manage token (kept out of URLs). */
export const MANAGE_TOKEN_HEADER = 'x-booking-manage-token';
