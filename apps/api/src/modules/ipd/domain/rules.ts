/** Phase 14A pure rules: bed-day charging (R14-7), length of stay and bed state changes (R14-3). */

export interface StaySpan {
  id: string;
  categoryId: string;
  fromAt: Date;
  toAt: Date | null;
}

export interface BedDay {
  day: string;
  stayId: string;
  categoryId: string;
}

/** Calendar date and HH:MM of an instant in a time zone. */
export function localParts(at: Date, timeZone: string): { date: string; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * R14-7: the days to charge for an admission, each with the bed stay held at the end of that day.
 *
 * - `open`: the stay continues; only complete days (up to the day before `at`) are charged.
 * - `final`: the stay ends at `at` (discharge, or a discharge being billed). The last day is charged when it is the
 *   admission day or when `at` is after the check-out time, at the stay held at `at`.
 *
 * A day without a bed at its end is not charged. Already posted days are filtered by the caller.
 */
export function bedDays(input: {
  admittedAt: Date;
  stays: StaySpan[];
  at: Date;
  mode: 'open' | 'final';
  checkoutTime: string;
  timeZone: string;
}): BedDay[] {
  const { stays, at, mode, timeZone } = input;
  const first = localParts(input.admittedAt, timeZone).date;
  const end = localParts(at, timeZone);
  const includeEnd = mode === 'final' && (end.date === first || end.time > input.checkoutTime);
  const last = includeEnd ? end.date : addDays(end.date, -1);
  const local = stays.map((s) => ({
    s,
    from: localParts(s.fromAt, timeZone).date,
    to: s.toAt ? localParts(s.toAt, timeZone).date : null,
  }));
  const out: BedDay[] = [];
  for (let day = first; day <= last; day = addDays(day, 1)) {
    let stay: StaySpan | undefined;
    if (includeEnd && day === end.date) {
      // The bed held at the end of the stay: the latest stay begun by then and not ended before it.
      stay = [...stays]
        .filter((s) => s.fromAt <= at && (!s.toAt || s.toAt >= at))
        .sort((a, b) => b.fromAt.getTime() - a.fromAt.getTime())[0];
    } else {
      // The bed held at midnight ending the day: begun on or before the day and not ended within it.
      stay = local.find((x) => x.from <= day && (x.to === null || x.to > day))?.s;
    }
    if (stay) out.push({ day, stayId: stay.id, categoryId: stay.categoryId });
  }
  return out;
}

/** Whole or part days between two instants, at least one. */
export function lengthOfStayDays(from: Date, to: Date): number {
  return Math.max(1, Math.ceil((to.getTime() - from.getTime()) / 86_400_000));
}

export type BedAction = 'block' | 'unblock' | 'clean';
/** R14-3: the hand-made bed changes and the statuses they start from. */
export const BED_ACTIONS: Record<BedAction, { from: string[]; message: string }> = {
  block: { from: ['available', 'cleaning'], message: 'Only a free bed can be blocked.' },
  unblock: { from: ['blocked'], message: 'This bed is not blocked.' },
  clean: { from: ['cleaning'], message: 'This bed is not waiting for cleaning.' },
};
