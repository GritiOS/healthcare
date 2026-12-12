import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { RequestContextStore } from '../../../platform/context';
import type { Db } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { SettingsService } from '../../../platform/settings';

export const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
export const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** Business days of a branch, in its time zone, and the day-end lock (R13-9, BL-06). */
@Injectable()
export class CashDay {
  constructor(private readonly settings: SettingsService) {}

  timeZone(db: Db, tenantId: string, branchId: string): Promise<string> {
    return this.settings.value<string>(db, tenantId, 'general.timeZone', {
      scopeType: 'branch',
      scopeId: branchId,
    });
  }

  /** The branch's business date of an instant (default now). */
  async dateOf(db: Db, tenantId: string, branchId: string, at?: Date): Promise<string> {
    const tz = await this.timeZone(db, tenantId, branchId);
    const r = await db.execute<{ d: string }>(
      sql`SELECT (coalesce(${at ? at.toISOString() : null}::timestamptz, now()) AT TIME ZONE ${tz})::date::text AS d`,
    );
    return r.rows[0]!.d;
  }

  /** End of the branch's current day, as an instant. */
  async endOfToday(db: Db, tenantId: string, branchId: string): Promise<Date> {
    const tz = await this.timeZone(db, tenantId, branchId);
    const r = await db.execute<{ t: string }>(
      sql`SELECT ((((now() AT TIME ZONE ${tz})::date + 1)::timestamp) AT TIME ZONE ${tz})::text AS t`,
    );
    return new Date(r.rows[0]!.t);
  }

  async isToday(db: Db, tenantId: string, branchId: string, at: Date): Promise<boolean> {
    return (await this.dateOf(db, tenantId, branchId, at)) === (await this.dateOf(db, tenantId, branchId));
  }

  async isClosed(db: Db, branchId: string, cashierId: string | null, date: string): Promise<boolean> {
    if (!cashierId) return false;
    const r = await db.execute(
      sql`SELECT 1 FROM app.cash_closings WHERE branch_id = ${branchId} AND cashier_id = ${cashierId}
           AND business_date = ${date}::date`,
    );
    return r.rows.length > 0;
  }

  /** Refuses money movements by the signed-in cashier once their day is closed. */
  async assertOpenNow(db: Db, tenantId: string, branchId: string): Promise<void> {
    const today = await this.dateOf(db, tenantId, branchId);
    if (await this.isClosed(db, branchId, actorId(), today))
      throw Errors.invalidTransition(
        'Your cash day at this branch is closed. Money can be taken again tomorrow.',
      );
  }

  /**
   * A record can be voided only on the day it was made, and not after its cashier closed that day (R9-7, BL-06).
   */
  async assertVoidable(
    db: Db,
    tenantId: string,
    branchId: string,
    cashierId: string | null,
    at: Date,
    what: string,
  ): Promise<void> {
    const day = await this.dateOf(db, tenantId, branchId, at);
    if (day !== (await this.dateOf(db, tenantId, branchId)))
      throw Errors.invalidTransition(`${what} can be voided only on the day they were made.`);
    if (await this.isClosed(db, branchId, cashierId, day))
      throw Errors.invalidTransition(`${what} of a closed cash day can no longer be voided.`);
  }
}
