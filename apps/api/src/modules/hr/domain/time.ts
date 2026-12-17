/** Minutes a time zone is ahead of UTC at an instant. */
const offsetMinutes = (ms: number, tz: string) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ms));
  const n = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000);
};

/** The instant of a local wall-clock date and HH:MM time in a time zone. */
export const zonedInstant = (date: string, time: string, tz: string): Date => {
  const guess = Date.parse(`${date}T${time.slice(0, 5)}:00Z`);
  let utc = guess - offsetMinutes(guess, tz) * 60_000;
  const again = offsetMinutes(utc, tz);
  utc = guess - again * 60_000;
  return new Date(utc);
};

/** The local HH:MM of an instant in a time zone. */
export const localTime = (at: Date, tz: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  }).format(at);

export const minutesBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 60_000);

/** Splits one CSV line; quoted fields may hold commas and doubled quotes. */
export const csvFields = (line: string): string[] => {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
};
