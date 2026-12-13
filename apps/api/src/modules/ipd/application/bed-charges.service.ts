import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { SettingsService } from '../../../platform/settings';
import { CashDay, ChargesService } from '../../billing';
import { bedDays } from '../domain/rules';
import { AdmissionRow, admissions, bedCategories, bedDayCharges, bedStays } from '../infrastructure/schema';
import { actorId } from './ipd-source';

const OPEN = ['admitted', 'discharge_initiated'] as const;

/**
 * R14-7, IP-03: one bed charge per admission and calendar day, at the tariff of the category held at the end of the
 * day. Posting is idempotent; a posted day is never recomputed.
 */
@Injectable()
export class BedChargesService {
  constructor(
    private readonly charges: ChargesService,
    private readonly cashDay: CashDay,
    private readonly settings: SettingsService,
  ) {}

  /** Days due for charging and not yet posted (see `post`). */
  async due(db: Db, tenantId: string, a: AdmissionRow, opts: { mode: 'open' | 'final'; at?: Date }) {
    const scope = { scopeType: 'branch' as const, scopeId: a.branchId };
    const [timeZone, checkoutTime, stays, posted] = await Promise.all([
      this.cashDay.timeZone(db, tenantId, a.branchId),
      this.settings.value<string>(db, tenantId, 'ipd.checkoutTime', scope),
      db.select().from(bedStays).where(eq(bedStays.admissionId, a.id)).orderBy(asc(bedStays.fromAt)),
      db.select({ day: bedDayCharges.day }).from(bedDayCharges).where(eq(bedDayCharges.admissionId, a.id)),
    ]);
    const done = new Set(posted.map((p) => p.day));
    return bedDays({
      admittedAt: a.admittedAt,
      stays,
      at: opts.at ?? new Date(),
      mode: opts.mode,
      checkoutTime,
      timeZone,
    }).filter((d) => !done.has(d.day));
  }

  /**
   * Posts the days not yet charged. `final` treats `at` as the end of the stay (discharge, or a bill once the
   * discharge is initiated); otherwise only complete days are posted. Returns the number of days posted.
   * `strict` refuses a category without a price; the nightly job skips it instead.
   */
  async post(
    db: Db,
    tenantId: string,
    a: AdmissionRow,
    opts: { mode: 'open' | 'final'; at?: Date; strict?: boolean },
  ): Promise<number> {
    const due = await this.due(db, tenantId, a, opts);
    if (!due.length) return 0;
    const cats = await db
      .select()
      .from(bedCategories)
      .where(
        inArray(
          bedCategories.id,
          due.map((d) => d.categoryId),
        ),
      );
    const catOf = new Map(cats.map((c) => [c.id, c]));
    const ctx = {
      encounterId: a.encounterId,
      hospitalId: a.hospitalId,
      branchId: a.branchId,
      patientId: a.patientId,
    };
    let n = 0;
    for (const d of due) {
      const cat = catOf.get(d.categoryId)!;
      let charge;
      try {
        charge = await this.charges.post(db, tenantId, ctx, {
          serviceId: cat.serviceId,
          quantity: 1,
          origin: 'bed',
          description: `${cat.name} – ${d.day}`.slice(0, 200),
        });
      } catch (e) {
        if (opts.strict)
          throw Errors.conflict(
            `The bed category "${cat.name}" has no price at this branch. Set a tariff for its service first.`,
            { code: 'bed_tariff_missing' },
          );
        void e;
        continue;
      }
      await db.insert(bedDayCharges).values({
        id: newId(),
        tenantId,
        admissionId: a.id,
        day: d.day,
        bedStayId: d.stayId,
        categoryId: d.categoryId,
        chargeId: charge!.id,
        createdBy: actorId(),
      });
      n += 1;
    }
    return n;
  }

  /** Posts the bed days of an admission before a bill (R14-7): the final day too once discharge is initiated. */
  postBeforeBill(db: Db, tenantId: string, a: AdmissionRow): Promise<number> {
    return this.post(db, tenantId, a, {
      mode: a.status === 'discharge_initiated' ? 'final' : 'open',
      strict: true,
    });
  }

  /** Nightly job body: complete days of every open admission in the tenant. */
  async postAll(db: Db, tenantId: string): Promise<number> {
    const open = await db
      .select()
      .from(admissions)
      .where(inArray(admissions.status, [...OPEN]));
    let n = 0;
    for (const a of open) n += await this.post(db, tenantId, a, { mode: 'open' });
    return n;
  }

  async days(db: Db, admissionId: string): Promise<number> {
    const rows = await db
      .select({ id: bedDayCharges.id })
      .from(bedDayCharges)
      .where(and(eq(bedDayCharges.admissionId, admissionId)));
    return rows.length;
  }
}
