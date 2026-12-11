/** Reset policy of a numbering series. */
export type ResetPolicy = 'never' | 'yearly' | 'financial_year' | 'monthly';

/** Period key of a counter for the given date (counters restart when the period changes). */
export function periodFor(policy: ResetPolicy, date: Date, fyStartMonth: number, timeZone: string): string {
  const { year, month } = localYearMonth(date, timeZone);
  switch (policy) {
    case 'never':
      return '';
    case 'yearly':
      return String(year);
    case 'monthly':
      return `${year}-${String(month).padStart(2, '0')}`;
    case 'financial_year': {
      const startYear = month >= fyStartMonth ? year : year - 1;
      return fyStartMonth === 1
        ? String(startYear)
        : `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
    }
  }
}

export interface FormatValues {
  seq: number;
  date: Date;
  timeZone: string;
  fyStartMonth: number;
  codes?: Record<string, string>;
}

const TOKEN_RE = /\{([A-Z]+)(?::(\d{1,2}))?\}/g;

/**
 * Formats a document number. Tokens: {SEQ:n} zero-padded sequence, {YYYY}, {YY}, {MM}, {FY} (e.g. 2026-27),
 * and any code passed in `codes` such as {HOSPITAL} or {BRANCH}.
 */
export function formatNumber(template: string, v: FormatValues): string {
  const { year, month } = localYearMonth(v.date, v.timeZone);
  const out = template.replace(TOKEN_RE, (whole, token: string, width?: string) => {
    switch (token) {
      case 'SEQ':
        return String(v.seq).padStart(width ? Number(width) : 1, '0');
      case 'YYYY':
        return String(year);
      case 'YY':
        return String(year % 100).padStart(2, '0');
      case 'MM':
        return String(month).padStart(2, '0');
      case 'FY':
        return periodFor('financial_year', v.date, v.fyStartMonth, v.timeZone);
      default: {
        const code = v.codes?.[token];
        if (code === undefined) throw new Error(`Unknown numbering token ${whole}`);
        return code;
      }
    }
  });
  return out;
}

export function validateTemplate(template: string): boolean {
  return /\{SEQ(?::\d{1,2})?\}/.test(template) && template.length <= 60;
}

function localYearMonth(date: Date, timeZone: string): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(date);
  const year = Number(parts.find((p) => p.type === 'year')?.value);
  const month = Number(parts.find((p) => p.type === 'month')?.value);
  return { year, month };
}
