/**
 * Pure scheduling rules (Phase 08, AP-01/AP-02/AP-05). Dates are calendar dates (YYYY-MM-DD) in the branch time
 * zone; instants are JavaScript dates.
 */

const partsFormatter = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = partsFormatter.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    partsFormatter.set(tz, f);
  }
  return f;
}

function zonedParts(instant: Date, tz: string) {
  const p = Object.fromEntries(
    formatter(tz)
      .formatToParts(instant)
      .map((x) => [x.type, x.value]),
  );
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour),
    minute: Number(p.minute),
    second: Number(p.second),
  };
}

/** Offset of the time zone from UTC at the instant, in minutes (IST: 330). */
export function tzOffsetMinutes(instant: Date, tz: string): number {
  const p = zonedParts(instant, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(instant.getTime() / 1000) * 1000) / 60000);
}

/** The instant at which the wall-clock `time` (HH:MM[:SS]) occurs on `date` in `tz`. */
export function zonedInstant(date: string, time: string, tz: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [hh = 0, mm = 0, ss = 0] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm, ss);
  const first = tzOffsetMinutes(new Date(guess), tz);
  let t = guess - first * 60000;
  const second = tzOffsetMinutes(new Date(t), tz);
  if (second !== first) t = guess - second * 60000;
  return new Date(t);
}

/** Calendar date of the instant in `tz`. */
export function localDate(instant: Date, tz: string): string {
  const p = zonedParts(instant, tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** ISO weekday (Monday 1 … Sunday 7) of a calendar date. */
export function isoWeekday(date: string): number {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export interface SessionInput {
  /** Wall-clock times, HH:MM or HH:MM:SS. */
  startsAt: string;
  endsAt: string;
  slotMinutes: number;
}
export interface LeaveInput {
  kind: 'leave' | 'block';
  startsAt: Date;
  endsAt: Date;
}
export interface BookedInput {
  startsAt: Date;
  overbooked: boolean;
}
export interface DayInput {
  date: string;
  timeZone: string;
  sessions: SessionInput[];
  leaves: LeaveInput[];
  /** Active appointments of the doctor on the day (requested, booked, checked in). */
  booked: BookedInput[];
  capacity: number;
  overbookLimit: number;
  now: Date;
}
export interface DaySlot {
  startsAt: Date;
  endsAt: Date;
  capacity: number;
  booked: number;
  available: boolean;
  unavailableReason: 'past' | 'leave' | 'block' | null;
  session: number;
}
export interface DaySession {
  startsAt: Date;
  endsAt: Date;
  overbookLimit: number;
  overbooked: number;
}

const overlaps = (aStart: Date, aEnd: Date, bStart: Date, bEnd: Date) => aStart < bEnd && bStart < aEnd;

/** Slots of one doctor at one branch on one day (AP-01, AP-02, AP-05). */
export function buildDay(input: DayInput): { sessions: DaySession[]; slots: DaySlot[] } {
  const sessions: DaySession[] = [];
  const slots: DaySlot[] = [];
  const ordered = [...input.sessions].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  ordered.forEach((s, index) => {
    const start = zonedInstant(input.date, s.startsAt, input.timeZone);
    const end = zonedInstant(input.date, s.endsAt, input.timeZone);
    sessions.push({
      startsAt: start,
      endsAt: end,
      overbookLimit: input.overbookLimit,
      overbooked: input.booked.filter((b) => b.overbooked && b.startsAt >= start && b.startsAt < end).length,
    });
    const step = s.slotMinutes * 60000;
    for (let t = start.getTime(); t + step <= end.getTime(); t += step) {
      const slotStart = new Date(t);
      const slotEnd = new Date(t + step);
      const booked = input.booked.filter((b) => b.startsAt >= slotStart && b.startsAt < slotEnd).length;
      const leave = input.leaves.find((l) => overlaps(slotStart, slotEnd, l.startsAt, l.endsAt));
      const reason = leave ? leave.kind : slotStart < input.now ? 'past' : null;
      slots.push({
        startsAt: slotStart,
        endsAt: slotEnd,
        capacity: input.capacity,
        booked,
        available: reason === null && booked < input.capacity,
        unavailableReason: reason,
        session: index,
      });
    }
  });
  return { sessions, slots };
}

export type PlacementResult =
  | { ok: true; slot: DaySlot; overbooked: boolean }
  | { ok: false; code: 'not_a_slot' | 'past' | 'leave' | 'block' | 'slot_full' | 'overbook_limit' };

/**
 * Whether an appointment can take the slot starting at `startsAt` (AP-01). A full slot needs an explicit
 * overbook, within the session's overbook limit.
 */
export function place(
  day: { sessions: DaySession[]; slots: DaySlot[] },
  startsAt: Date,
  overbook: boolean,
): PlacementResult {
  const slot = day.slots.find((s) => s.startsAt.getTime() === startsAt.getTime());
  if (!slot) return { ok: false, code: 'not_a_slot' };
  if (slot.unavailableReason) return { ok: false, code: slot.unavailableReason };
  if (slot.booked < slot.capacity) return { ok: true, slot, overbooked: false };
  if (!overbook) return { ok: false, code: 'slot_full' };
  const session = day.sessions[slot.session]!;
  if (session.overbooked >= session.overbookLimit) return { ok: false, code: 'overbook_limit' };
  return { ok: true, slot, overbooked: true };
}

/** Queue order (R8-4): priority first, then arrival or appointments-first. */
export function queueOrder<
  T extends { priority: boolean; checkedInAt: Date; appointmentStartsAt: Date | null; tokenNumber: number },
>(entries: T[], order: 'arrival' | 'appointments_first'): T[] {
  return [...entries].sort((a, b) => {
    if (a.priority !== b.priority) return a.priority ? -1 : 1;
    if (order === 'appointments_first') {
      const aa = a.appointmentStartsAt ? 0 : 1;
      const bb = b.appointmentStartsAt ? 0 : 1;
      if (aa !== bb) return aa - bb;
      if (a.appointmentStartsAt && b.appointmentStartsAt && +a.appointmentStartsAt !== +b.appointmentStartsAt)
        return +a.appointmentStartsAt - +b.appointmentStartsAt;
    }
    if (+a.checkedInAt !== +b.checkedInAt) return +a.checkedInAt - +b.checkedInAt;
    return a.tokenNumber - b.tokenNumber;
  });
}

/** Masks an email or phone for logs and lists: r***@example.com, +91******3210. */
export function maskAddress(value: string): string {
  const at = value.indexOf('@');
  if (at > 0) return `${value[0]}***${value.slice(at)}`;
  return value.length > 4
    ? `${value.slice(0, 3)}${'*'.repeat(Math.max(0, value.length - 7))}${value.slice(-4)}`
    : '****';
}
