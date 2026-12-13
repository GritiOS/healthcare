/** Phase 14B pure rules: dose schedules (R14-20), dose states (R14-21) and late entries (NU-02). */
import { addDays, localParts } from './rules';

/** The instant of a local date and HH:MM in a time zone (DST-safe: the offset is checked twice). */
export function zonedInstant(date: string, time: string, timeZone: string): Date {
  const wanted = Date.parse(`${date}T${time}:00Z`);
  let guess = wanted;
  for (let i = 0; i < 2; i++) {
    const p = localParts(new Date(guess), timeZone);
    const shown = Date.parse(`${p.date}T${p.time}:00Z`);
    guess += wanted - shown;
  }
  return new Date(guess);
}

export interface ScheduledOrder {
  prn: boolean;
  times: string[];
  startAt: Date;
  endAt: Date | null;
  stoppedAt: Date | null;
}

/** When an order stops giving doses: its end or its stop, whichever is first. */
export function orderEnd(o: Pick<ScheduledOrder, 'endAt' | 'stoppedAt'>): Date | null {
  if (o.endAt && o.stoppedAt) return o.endAt < o.stoppedAt ? o.endAt : o.stoppedAt;
  return o.endAt ?? o.stoppedAt;
}

/**
 * R14-20: the scheduled doses of an order in [from, to): each frequency time on each local day, from the order's
 * start (inclusive) to its end or stop (exclusive). As-needed orders have no schedule.
 */
export function doseTimes(o: ScheduledOrder, from: Date, to: Date, timeZone: string): Date[] {
  if (o.prn || !o.times.length) return [];
  const end = orderEnd(o);
  const lo = o.startAt > from ? o.startAt : from;
  const hi = end && end < to ? end : to;
  if (lo >= hi) return [];
  const out: Date[] = [];
  const last = addDays(localParts(hi, timeZone).date, 1);
  for (let day = addDays(localParts(lo, timeZone).date, -1); day <= last; day = addDays(day, 1))
    for (const t of o.times) {
      const at = zonedInstant(day, t, timeZone);
      if (at >= lo && at < hi) out.push(at);
    }
  return out.sort((a, b) => a.getTime() - b.getTime());
}

export type OpenDoseState = 'upcoming' | 'due' | 'overdue';
/** A dose not yet recorded: upcoming before its time, due up to the late window after it, then overdue. */
export function openDoseState(scheduledAt: Date, now: Date, lateMinutes: number): OpenDoseState {
  if (scheduledAt > now) return 'upcoming';
  return now.getTime() - scheduledAt.getTime() <= lateMinutes * 60_000 ? 'due' : 'overdue';
}

/** NU-02: minutes an entry is late, or null when within `nursing.lateEntryMinutes` of the time it describes. */
export function lateBy(actualAt: Date, recordedAt: Date, lateMinutes: number): number | null {
  const m = Math.floor((recordedAt.getTime() - actualAt.getTime()) / 60_000);
  return m > lateMinutes ? m : null;
}

/** Local date span [from, to) as instants. */
export function localDayRange(date: string, days: number, timeZone: string): { from: Date; to: Date } {
  return {
    from: zonedInstant(date, '00:00', timeZone),
    to: zonedInstant(addDays(date, days), '00:00', timeZone),
  };
}
