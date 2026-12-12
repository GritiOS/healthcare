/** Wall-clock helpers for a branch time zone (appointments are shown in the branch's zone, not the browser's). */

function parts(instant: Date, tz: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(instant)
      .map((x) => [x.type, x.value]),
  );
  return p as Record<'year' | 'month' | 'day' | 'hour' | 'minute' | 'second', string>;
}

/** Calendar date (YYYY-MM-DD) of the instant in the time zone. */
export function dateIn(instant: Date, tz: string): string {
  const p = parts(instant, tz);
  return `${p.year}-${p.month}-${p.day}`;
}

/** The instant of midnight starting `date` in `tz`. */
export const startOfDay = (date: string, tz: string) => zonedInstant(date, '00:00', tz);

/** The instant at which the wall-clock `time` (HH:MM) occurs on `date` in `tz`. */
export function zonedInstant(date: string, time: string, tz: string): Date {
  const guess = Date.parse(`${date}T${time}:00Z`);
  const offset = (at: number) => {
    const p = parts(new Date(at), tz);
    return (
      Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(at / 1000) * 1000
    );
  };
  let t = guess - offset(guess);
  const second = offset(t);
  if (guess - second !== t) t = guess - second;
  return new Date(t);
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const timeIn = (iso: string, tz: string) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(
    new Date(iso),
  );

export const dateTimeIn = (iso: string, tz: string) =>
  new Intl.DateTimeFormat('en-IN', {
    timeZone: tz,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));

export const longDate = (date: string) =>
  new Intl.DateTimeFormat('en-IN', {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(`${date}T00:00:00Z`));

/** Today in the browser's zone; the server answers with the branch's own date where it matters. */
export const browserToday = () => dateIn(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone);
