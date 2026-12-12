import { Inject, Injectable } from '@nestjs/common';
import type { PublicAppointment, PublicBookInput, PublicBookingInfo } from '@hms/contracts';
import { READ_ONLY_SUBSCRIPTION_STATES } from '@hms/contracts';
import { createHash, randomInt } from 'node:crypto';
import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { AuditService } from '../../../platform/audit';
import { ENV, Env } from '../../../platform/config';
import { RequestContextStore } from '../../../platform/context';
import { Jwt, safeEqual } from '../../../platform/crypto';
import { DatabaseService, Db } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { AppError, Errors, RateLimitService } from '../../../platform/http';
import { MailService } from '../../../platform/mail';
import { REDIS } from '../../../platform/redis';
import { SubscriptionStatusCache, TenantStatusCache } from '../../../platform/tenancy';
import { UsageService } from '../../../platform/usage';
import { addDays } from '../domain/rules';
import { AppointmentRow, appointments } from '../infrastructure/schema';
import { AppointmentsService } from './appointments.service';
import { AppointmentNotifier } from './notifier';
import { ScheduleSource } from './schedule-source';
import { BranchSettings, SchedulingService } from './scheduling.service';

const BOOKING_AUDIENCE = 'hms-booking';
const ISSUER = 'hms';
const CODE_TTL = 600;
const CODE_ATTEMPTS = 5;
const TOKEN_TTL = 1800;

const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const unavailable = () => Errors.notFound('Online booking');

/**
 * Public booking page (Phase 08, ADJ-07, AP-10, R8-1…R8-3). No login: the patient proves an email address with a
 * 6-digit code and books with a short-lived token. Nothing here reveals patient records.
 */
@Injectable()
export class PublicBookingService {
  constructor(
    private readonly db: DatabaseService,
    private readonly scheduling: SchedulingService,
    private readonly source: ScheduleSource,
    private readonly appointments: AppointmentsService,
    private readonly notifier: AppointmentNotifier,
    private readonly entitlements: EntitlementService,
    private readonly tenantStatus: TenantStatusCache,
    private readonly subscriptionStatus: SubscriptionStatusCache,
    private readonly rateLimit: RateLimitService,
    private readonly mail: MailService,
    private readonly usage: UsageService,
    private readonly audit: AuditService,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private actAsPatient() {
    const ctx = RequestContextStore.get();
    if (ctx) ctx.actor = { type: 'patient', id: null, label: 'Online booking' };
  }

  /** Active tenant with online booking enabled; `forWrite` also refuses read-only subscriptions (AP-11). */
  private async tenant(slug: string, forWrite = false): Promise<{ id: string; name: string }> {
    const r = await this.db.platformTransaction((db) =>
      db.execute<{ id: string; name: string }>(
        sql`SELECT id, display_name AS name FROM platform.tenants WHERE slug = ${slug} AND status = 'active'`,
      ),
    );
    const t = r.rows[0];
    if (!t || (await this.tenantStatus.status(t.id)) !== 'active') throw unavailable();
    const sub = await this.subscriptionStatus.status(t.id);
    if (sub === 'archived') throw unavailable();
    if (forWrite && sub && (READ_ONLY_SUBSCRIPTION_STATES as readonly string[]).includes(sub))
      throw Errors.conflict('Online booking is not available at the moment. Please call the clinic.', {
        code: 'booking_unavailable',
      });
    const enabled = await this.db.tenantTransaction(t.id, (db) =>
      this.entitlements.isFeatureEnabled(db, t.id, 'online_booking'),
    );
    if (!enabled) throw unavailable();
    return t;
  }

  /** Branch with online booking on; doctor opted in and working there (R8-2). */
  private async bookable(db: Db, tenantId: string, branchId: string, doctorId?: string) {
    const branch = await this.source.branch(db, branchId);
    if (!branch?.isActive) throw unavailable();
    const s = await this.scheduling.branchSettings(db, tenantId, branchId);
    if (!s.onlineEnabled) throw unavailable();
    if (doctorId) {
      const d = await this.source.doctor(db, doctorId);
      const today = this.scheduling.today(s);
      if (!d?.onlineBooking || d.status !== 'active' || !d.isPrescriber) throw unavailable();
      if (!(await this.source.doctorsAt(db, branchId, today)).includes(doctorId)) throw unavailable();
    }
    return { branch, s };
  }

  /** Link staff share with patients (the slug is not shown anywhere else in the product). */
  async link(db: Db, tenantId: string) {
    const r = await this.db.platformTransaction((pdb) =>
      pdb.execute<{ slug: string }>(sql`SELECT slug FROM platform.tenants WHERE id = ${tenantId}`),
    );
    return {
      url: `${this.env.BOOKING_APP_URL}/${r.rows[0]!.slug}`,
      featureEnabled: await this.entitlements.isFeatureEnabled(db, tenantId, 'online_booking'),
    };
  }

  async info(slug: string): Promise<PublicBookingInfo> {
    const t = await this.tenant(slug);
    return this.db.tenantTransaction(t.id, async (db) => {
      const branchRows = await db.execute<{ id: string }>(
        sql`SELECT b.id FROM app.branches b JOIN app.hospitals h ON h.id = b.hospital_id
             WHERE b.is_active AND h.is_active ORDER BY h.name, b.name`,
      );
      const branches: PublicBookingInfo['branches'] = [];
      const doctorBranches = new Map<string, string[]>();
      for (const { id } of branchRows.rows) {
        const s = await this.scheduling.branchSettings(db, t.id, id);
        if (!s.onlineEnabled) continue;
        const b = (await this.source.branch(db, id))!;
        branches.push({
          id,
          name: b.name,
          hospitalName: b.hospitalName,
          address: b.address,
          maxDaysAhead: s.maxDaysAhead,
        });
        for (const d of await this.source.doctorsAt(db, id, this.scheduling.today(s)))
          doctorBranches.set(d, [...(doctorBranches.get(d) ?? []), id]);
      }
      const doctors = await this.source.doctors(db, [...doctorBranches.keys()]);
      const online = [...doctors.values()].filter(
        (d) => d.onlineBooking && d.isPrescriber && d.status === 'active',
      );
      const specialties = await this.source.specialtiesOf(
        db,
        online.map((d) => d.id),
      );
      return {
        organization: { name: await this.source.organizationName(db) },
        branches,
        doctors: online
          .map((d) => ({
            id: d.id,
            name: d.name,
            specialties: specialties.get(d.id) ?? [],
            branchIds: doctorBranches.get(d.id)!,
          }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      };
    });
  }

  async slots(slug: string, q: { branchId: string; doctorId: string; date: string }) {
    const t = await this.tenant(slug);
    return this.db.tenantTransaction(t.id, async (db) => {
      const { s } = await this.bookable(db, t.id, q.branchId, q.doctorId);
      const today = this.scheduling.today(s);
      if (q.date < today || q.date > addDays(today, s.maxDaysAhead))
        return { timeZone: s.timeZone, slots: [] };
      const day = await this.scheduling.doctorDay(db, s, q.branchId, q.doctorId, q.date);
      const earliest = Date.now() + s.minNoticeHours * 3_600_000;
      // Only availability: no counts, names or other bookings (AP-10).
      return {
        timeZone: s.timeZone,
        slots: day.slots.map((x) => ({
          startsAt: x.startsAt.toISOString(),
          available: x.available && x.startsAt.getTime() >= earliest,
        })),
      };
    });
  }

  private codeKey(tenantId: string, email: string) {
    return `booking-code:${tenantId}:${sha(email.toLowerCase())}`;
  }

  /** Sends a verification code. Always answers the same way, whether or not the address is known. */
  async requestCode(slug: string, email: string, ip: string | undefined): Promise<void> {
    const t = await this.tenant(slug, true);
    await this.rateLimit.consume(
      `booking-code:ip:${ip ?? 'unknown'}`,
      10 * this.env.AUTH_IP_LIMIT_FACTOR,
      3600,
    );
    await this.rateLimit.consume(`booking-code:email:${sha(email.toLowerCase())}`, 5, 3600);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.redis.set(
      this.codeKey(t.id, email),
      JSON.stringify({ hash: sha(`${t.id}:${code}`), attempts: 0 }),
      'EX',
      CODE_TTL,
    );
    // Verification codes are essential messages: sent directly (never stored) and counted against the quota.
    await this.mail.send({
      to: email,
      subject: `Your booking code: ${code}`,
      text:
        `Your code to book an appointment with ${t.name} is ${code}.\n` +
        `It expires in 10 minutes. If you did not ask for it, ignore this email.`,
    });
    await this.usage.increment(t.id, 'email_monthly');
  }

  async confirmCode(slug: string, email: string, code: string) {
    const t = await this.tenant(slug, true);
    const key = this.codeKey(t.id, email);
    const raw = await this.redis.get(key);
    const invalid = () =>
      Errors.validation([{ field: 'code', code: 'invalid', message: 'The code is wrong or has expired.' }]);
    if (!raw) throw invalid();
    const stored = JSON.parse(raw) as { hash: string; attempts: number };
    if (stored.attempts >= CODE_ATTEMPTS) {
      await this.redis.del(key);
      throw invalid();
    }
    if (!safeEqual(stored.hash, sha(`${t.id}:${code}`))) {
      const ttl = await this.redis.ttl(key);
      await this.redis.set(
        key,
        JSON.stringify({ ...stored, attempts: stored.attempts + 1 }),
        'EX',
        Math.max(ttl, 1),
      );
      throw invalid();
    }
    await this.redis.del(key);
    const iat = Math.floor(Date.now() / 1000);
    const bookingToken = Jwt.sign(
      {
        sub: email.toLowerCase(),
        sid: 'booking',
        iat,
        exp: iat + TOKEN_TTL,
        iss: ISSUER,
        aud: BOOKING_AUDIENCE,
        tid: t.id,
      },
      this.env.JWT_SECRET,
    );
    return { bookingToken, expiresIn: TOKEN_TTL };
  }

  private async describe(db: Db, a: AppointmentRow, s: BranchSettings): Promise<PublicAppointment> {
    const [branch, doctor, org] = await Promise.all([
      this.source.branch(db, a.branchId),
      this.source.doctor(db, a.doctorMembershipId),
      this.source.organizationName(db),
    ]);
    return {
      number: a.number,
      status: a.status,
      organizationName: org,
      branchName: branch ? `${branch.hospitalName}, ${branch.name}` : '',
      branchAddress: branch?.address ?? null,
      doctorName: doctor?.name ?? '',
      startsAt: a.startsAt.toISOString(),
      timeZone: s.timeZone,
      name: a.requesterName ?? '',
      canCancel:
        ['requested', 'booked'].includes(a.status) &&
        a.startsAt.getTime() - s.cancelCutoffHours * 3_600_000 > Date.now(),
    };
  }

  async book(slug: string, input: PublicBookInput) {
    const t = await this.tenant(slug, true);
    const claims = Jwt.verify(input.bookingToken, this.env.JWT_SECRET, {
      iss: ISSUER,
      aud: BOOKING_AUDIENCE,
    });
    if (!claims || claims.tid !== t.id)
      throw new AppError('unauthenticated', 'Your email verification has expired. Verify your email again.');
    const email = claims.sub;
    this.actAsPatient();
    return this.db.tenantTransaction(t.id, async (db) => {
      const { s } = await this.bookable(db, t.id, input.branchId, input.doctorId);
      // AP-10: limit upcoming online bookings per verified address.
      const r = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(appointments)
        .where(
          and(
            eq(appointments.source, 'online'),
            sql`lower(${appointments.requesterEmail}) = ${email}`,
            inArray(appointments.status, ['requested', 'booked']),
            gt(appointments.startsAt, new Date()),
          ),
        );
      if ((r[0]?.n ?? 0) >= s.maxActivePerContact)
        throw Errors.conflict(
          `You already have ${s.maxActivePerContact} upcoming online bookings. Cancel one or call the clinic.`,
          { code: 'too_many_bookings' },
        );
      const row = await this.appointments.place(db, t.id, s, {
        branchId: input.branchId,
        doctorId: input.doctorId,
        startsAt: new Date(input.startsAt),
        patientId: null,
        source: 'online',
        status: s.autoConfirm ? 'booked' : 'requested',
        notes: input.notes,
        requester: {
          name: input.name,
          sex: input.sex,
          birthYear: input.birthYear,
          mobile: input.mobile ?? null,
          email,
        },
        online: true,
      });
      await this.audit.record(db, {
        tenantId: t.id,
        action: row.status === 'booked' ? 'appointment.booked' : 'appointment.requested',
        resourceType: 'appointment',
        resourceId: row.id,
        branchId: row.branchId,
        changes: {
          number: row.number,
          doctorId: row.doctorMembershipId,
          startsAt: row.startsAt.toISOString(),
          source: 'online',
        },
      });
      await this.notifier.notify(db, t.id, row, s, row.status === 'booked' ? 'booked' : 'requested');
      return { ...(await this.describe(db, row, s)), manageToken: this.notifier.manageToken(t.id, row) };
    });
  }

  private async managed(token: string | undefined) {
    const parsed = token ? this.notifier.verifyManageToken(token) : null;
    if (!parsed) throw new AppError('unauthenticated', 'This link is not valid or has expired.');
    if ((await this.tenantStatus.status(parsed.tenantId)) !== 'active') throw unavailable();
    return parsed;
  }

  async view(token: string | undefined): Promise<PublicAppointment> {
    const m = await this.managed(token);
    return this.db.tenantTransaction(m.tenantId, async (db) => {
      const [a] = await db.select().from(appointments).where(eq(appointments.id, m.appointmentId));
      if (!a || a.source !== 'online') throw Errors.notFound('Appointment');
      // Follow reschedules made by the clinic to the current appointment.
      const current = await this.follow(db, a);
      return this.describe(
        db,
        current,
        await this.scheduling.branchSettings(db, m.tenantId, current.branchId),
      );
    });
  }

  private async follow(db: Db, a: AppointmentRow): Promise<AppointmentRow> {
    let current = a;
    for (let i = 0; i < 20 && current.rescheduledToId; i++) {
      const [next] = await db.select().from(appointments).where(eq(appointments.id, current.rescheduledToId));
      if (!next) break;
      current = next;
    }
    return current;
  }

  async cancel(token: string | undefined, reason?: string): Promise<PublicAppointment> {
    const m = await this.managed(token);
    this.actAsPatient();
    return this.db.tenantTransaction(m.tenantId, async (db) => {
      const [a] = await db.select().from(appointments).where(eq(appointments.id, m.appointmentId));
      if (!a || a.source !== 'online') throw Errors.notFound('Appointment');
      const current = await this.follow(db, a);
      const s = await this.scheduling.branchSettings(db, m.tenantId, current.branchId);
      const view = await this.describe(db, current, s);
      if (!view.canCancel)
        throw Errors.invalidTransition(
          `Online cancellation closes ${s.cancelCutoffHours} hours before the appointment. Please call the clinic.`,
        );
      await this.appointments.cancel(
        db,
        m.tenantId,
        current.id,
        current.version,
        reason ?? 'Cancelled by the patient online',
        {
          byPatient: true,
          row: current,
        },
      );
      const [after] = await db.select().from(appointments).where(eq(appointments.id, current.id));
      return this.describe(db, after!, s);
    });
  }
}
