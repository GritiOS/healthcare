import type { IdentifierType } from '@hms/contracts';

/**
 * Estimated birth date from an age (PT-03): the same day and month as `today`, `years` and `months` earlier. The
 * record is flagged as estimated; the age itself is never stored.
 */
export function estimatedBirthDate(years: number, months = 0, today = new Date()): string {
  const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  d.setUTCMonth(d.getUTCMonth() - (years * 12 + months));
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(today.getUTCDate(), lastDay));
  return d.toISOString().slice(0, 10);
}

/** Identifier values are compared and stored in one canonical form. */
export function normalizeIdentifier(type: IdentifierType, value: string): string {
  const v = value.trim();
  switch (type) {
    case 'abha_number': {
      const digits = v.replace(/\D/g, '');
      return `${digits.slice(0, 2)}-${digits.slice(2, 6)}-${digits.slice(6, 10)}-${digits.slice(10, 14)}`;
    }
    case 'abha_address':
      return v.toLowerCase();
    case 'passport':
    case 'voter_id':
    case 'pan':
    case 'driving_licence':
      return v.replace(/[\s-]/g, '').toUpperCase();
    default:
      return v;
  }
}

export type DuplicateReason = 'identifier' | 'mobile' | 'name' | 'birth_year' | 'sex';

export interface DuplicateSignals {
  identifier: boolean;
  mobile: boolean;
  /** pg_trgm similarity of the names, 0–1. */
  nameSimilarity: number;
  /** Birth years within the tolerance (±1 year, ±2 when either date is estimated). */
  birthYear: boolean | null;
  sex: boolean | null;
}

/**
 * Duplicate rule (PT-03): an identifier match alone, or a similar name together with the same mobile or birth year,
 * or a near-identical name and the same sex when no birth information is given. Returns null when not a candidate.
 */
export function duplicateScore(s: DuplicateSignals): { score: number; reasons: DuplicateReason[] } | null {
  const similarName = s.nameSimilarity >= 0.45;
  const candidate =
    s.identifier ||
    (similarName && (s.mobile || s.birthYear === true)) ||
    (s.nameSimilarity >= 0.8 && s.sex !== false && s.birthYear === null);
  if (!candidate || (s.sex === false && !s.identifier)) return null;
  const signals: [boolean, number, DuplicateReason][] = [
    [s.identifier, 100, 'identifier'],
    [s.mobile, 40, 'mobile'],
    [similarName, Math.round(s.nameSimilarity * 50), 'name'],
    [s.birthYear === true, 20, 'birth_year'],
    [s.sex === true, 5, 'sex'],
  ];
  const hit = signals.filter(([on]) => on);
  const score = hit.reduce((sum, [, points]) => sum + points, 0);
  const reasons = hit.map(([, , reason]) => reason);
  return { score, reasons };
}

export function birthYearsMatch(
  a: string | null,
  aEstimated: boolean,
  b: string | null,
  bEstimated: boolean,
) {
  if (!a || !b) return null;
  const tolerance = aEstimated || bEstimated ? 2 : 1;
  return Math.abs(Number(a.slice(0, 4)) - Number(b.slice(0, 4))) <= tolerance;
}

export type SniffedType = 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp';

/** Content type from the file's first bytes (PT-07); the browser-supplied type is not trusted. */
export function sniffContentType(bytes: Buffer): SniffedType | null {
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return 'image/png';
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  )
    return 'image/webp';
  return null;
}

const EXTENSIONS: Record<SniffedType, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** A safe download file name: printable characters only, extension matching the real type. */
export function safeFileName(original: string, type: SniffedType): string {
  const base = original
    .replace(/\.[A-Za-z0-9]{1,5}$/, '')
    .replace(/[^\p{L}\p{N} ._-]/gu, '_')
    .trim()
    .slice(0, 100);
  return `${base || 'document'}.${EXTENSIONS[type]}`;
}
