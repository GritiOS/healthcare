import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { ENV, Env } from '../../../platform/config';
import { Jwt } from '../../../platform/crypto';
import type { Db } from '../../../platform/database';
import {
  NotificationRow,
  NotificationService,
  NotificationTemplates,
  RenderedMessage,
} from '../../../platform/notifications';
import { AppointmentRow, appointments } from '../infrastructure/schema';
import { ScheduleSource } from './schedule-source';
import { BranchSettings, SchedulingService } from './scheduling.service';

export const MANAGE_AUDIENCE = 'hms-booking-manage';
const ISSUER = 'hms';
const RESOURCE = 'appointment';

type Template = 'booked' | 'requested' | 'confirmed' | 'rescheduled' | 'cancelled' | 'reminder';

/** Which status a message still applies to when it is sent. */
const APPLIES: Record<Template, AppointmentRow['status'][]> = {
  booked: ['booked'],
  requested: ['requested'],
  confirmed: ['booked'],
  rescheduled: ['booked', 'requested'],
  cancelled: ['cancelled'],
  reminder: ['booked'],
};
const SUBJECT: Record<Template, string> = {
  booked: 'Appointment confirmed',
  requested: 'Appointment request received',
  confirmed: 'Appointment confirmed',
  rescheduled: 'Appointment changed',
  cancelled: 'Appointment cancelled',
  reminder: 'Appointment reminder',
};

/**
 * Appointment messages (AP-09): built-in texts with no clinical content (R8-5), rendered from the appointment when
 * the worker sends them, so a cancelled appointment never gets a reminder.
 */
@Injectable()
export class AppointmentNotifier implements OnModuleInit {
  constructor(
    private readonly notifications: NotificationService,
    private readonly templates: NotificationTemplates,
    private readonly source: ScheduleSource,
    private readonly scheduling: SchedulingService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    for (const t of Object.keys(APPLIES) as Template[])
      this.templates.register(`appointment.${t}`, (db, n) => this.render(db, n, t));
  }

  /** Signed link for patients to view and cancel an online booking (kept in the URL fragment). */
  manageToken(tenantId: string, a: Pick<AppointmentRow, 'id' | 'startsAt'>): string {
    const iat = Math.floor(Date.now() / 1000);
    return Jwt.sign(
      {
        sub: a.id,
        sid: 'manage',
        iat,
        exp: Math.floor(a.startsAt.getTime() / 1000) + 86_400,
        iss: ISSUER,
        aud: MANAGE_AUDIENCE,
        tid: tenantId,
      },
      this.env.JWT_SECRET,
    );
  }

  verifyManageToken(token: string): { tenantId: string; appointmentId: string } | null {
    const c = Jwt.verify(token, this.env.JWT_SECRET, { iss: ISSUER, aud: MANAGE_AUDIENCE });
    if (!c || typeof c.tid !== 'string') return null;
    return { tenantId: c.tid, appointmentId: c.sub };
  }

  /** Email address for the appointment, or null when there is none or the patient opted out (AP-09). */
  private async recipient(db: Db, a: AppointmentRow): Promise<string | null> {
    if (a.patientId) {
      const p = await this.source.patient(db, a.patientId);
      if (p?.email && !p.communicationOptOuts.includes('email')) return p.email;
      if (p?.email || a.source !== 'online') return null;
    }
    return a.requesterEmail;
  }

  /** Queues the message for an event and (re)schedules the reminder. */
  async notify(
    db: Db,
    tenantId: string,
    a: AppointmentRow,
    s: BranchSettings,
    event: Template,
  ): Promise<void> {
    if (!s.emailEnabled) return;
    const to = await this.recipient(db, a);
    if (!to) return;
    const base = {
      channel: 'email' as const,
      recipient: to,
      resourceType: RESOURCE,
      resourceId: a.id,
      branchId: a.branchId,
    };
    await this.notifications.enqueue(db, tenantId, {
      ...base,
      template: `appointment.${event}`,
      essential: event !== 'reminder',
      dedupeKey: `appointment:${a.id}:${event}:${a.version}`,
    });
    if (event === 'cancelled') {
      await this.notifications.cancelPending(db, RESOURCE, a.id, ['appointment.reminder']);
      return;
    }
    if (a.status === 'booked' && s.reminderHours > 0) {
      const at = new Date(a.startsAt.getTime() - s.reminderHours * 3_600_000);
      if (at > new Date())
        await this.notifications.enqueue(db, tenantId, {
          ...base,
          template: 'appointment.reminder',
          scheduledFor: at,
          dedupeKey: `appointment:${a.id}:reminder`,
        });
    }
  }

  async cancelReminders(db: Db, appointmentId: string): Promise<void> {
    await this.notifications.cancelPending(db, RESOURCE, appointmentId);
  }

  private async render(db: Db, n: NotificationRow, t: Template): Promise<RenderedMessage | null> {
    const [a] = await db.select().from(appointments).where(eq(appointments.id, n.resourceId));
    if (!a || !APPLIES[t].includes(a.status)) return null;
    const [branch, doctor, org, patient] = await Promise.all([
      this.source.branch(db, a.branchId),
      this.source.doctor(db, a.doctorMembershipId),
      this.source.organizationName(db),
      a.patientId ? this.source.patient(db, a.patientId) : Promise.resolve(null),
    ]);
    const tz = (await this.scheduling.branchSettings(db, a.tenantId, a.branchId)).timeZone;
    const when = new Intl.DateTimeFormat('en-IN', {
      timeZone: tz,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(a.startsAt);
    const name = patient?.name ?? a.requesterName ?? 'patient';
    const place = [branch?.hospitalName, branch?.name].filter(Boolean).join(', ');
    const line: Record<Template, string> = {
      booked: `Your appointment with ${doctor?.name} at ${place} is confirmed for ${when}.`,
      requested: `We received your request for an appointment with ${doctor?.name} at ${place} on ${when}. You will get another email when the clinic confirms it.`,
      confirmed: `Your appointment with ${doctor?.name} at ${place} on ${when} has been confirmed.`,
      rescheduled: `Your appointment has been moved. New time: ${when}, with ${doctor?.name} at ${place}.`,
      cancelled: `Your appointment with ${doctor?.name} at ${place} on ${when} has been cancelled.`,
      reminder: `This is a reminder of your appointment with ${doctor?.name} at ${place} on ${when}.`,
    };
    const manage =
      a.source === 'online' && t !== 'cancelled'
        ? `\nTo view or cancel this booking: ${this.env.BOOKING_APP_URL}/manage#t=${this.manageToken(a.tenantId, a)}\n`
        : '';
    const address = branch?.address ? `\nAddress: ${branch.address}` : '';
    return {
      subject: `${SUBJECT[t]} – ${a.number}`,
      text:
        `Hello ${name},\n\n${line[t]}\nAppointment number: ${a.number}${address}\n${manage}\n` +
        `This is an automated message from ${org}. Please do not reply.`,
    };
  }
}
