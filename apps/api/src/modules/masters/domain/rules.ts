/** Pure master-data rules (Phase 06 MD-02, MD-09), kept free of I/O for unit tests. */

export interface TariffCandidate {
  scopeType: 'organization' | 'hospital' | 'branch';
  patientCategoryId: string | null;
  effectiveFrom: Date;
  effectiveTo: Date | null;
}

const SCOPE_RANK = { branch: 0, hospital: 1, organization: 2 } as const;

/**
 * MD-02: among rows effective at `at` (already limited to the branch's chain), the most specific scope wins; at the
 * same scope a row for the patient's category beats a general row; then the latest start wins.
 */
export function pickTariff<T extends TariffCandidate>(
  rows: T[],
  patientCategoryId: string | null,
  at: Date,
): T | null {
  const t = at.getTime();
  const eligible = rows.filter(
    (r) =>
      r.effectiveFrom.getTime() <= t &&
      (r.effectiveTo === null || r.effectiveTo.getTime() > t) &&
      (r.patientCategoryId === null || r.patientCategoryId === patientCategoryId),
  );
  eligible.sort(
    (a, b) =>
      SCOPE_RANK[a.scopeType] - SCOPE_RANK[b.scopeType] ||
      Number(a.patientCategoryId === null) - Number(b.patientCategoryId === null) ||
      b.effectiveFrom.getTime() - a.effectiveFrom.getTime(),
  );
  return eligible[0] ?? null;
}

/** Minutes since midnight for "HH:MM" or "HH:MM:SS". */
export const minutes = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return h! * 60 + m!;
};

export interface Session {
  weekday: number;
  opensAt: string;
  closesAt: string;
}

/** Sessions of one branch must not overlap on the same weekday. Returns indexes of offending sessions. */
export function overlappingSessions(sessions: Session[]): number[] {
  const bad = new Set<number>();
  sessions.forEach((a, i) =>
    sessions.forEach((b, j) => {
      if (
        i < j &&
        a.weekday === b.weekday &&
        minutes(a.opensAt) < minutes(b.closesAt) &&
        minutes(b.opensAt) < minutes(a.closesAt)
      )
        bad.add(j);
    }),
  );
  return [...bad];
}

export interface AvailabilityRow {
  branchId: string;
  weekday: number;
  startsAt: string;
  endsAt: string;
  validFrom: string;
  validTo?: string | null;
}

export interface RuleViolation {
  index: number;
  field: string;
  message: string;
}

const datesOverlap = (a: AvailabilityRow, b: AvailabilityRow) =>
  a.validFrom <= (b.validTo ?? '9999-12-31') && b.validFrom <= (a.validTo ?? '9999-12-31');

/**
 * MD-09: each availability row lies inside one working session of its branch on that weekday, and a doctor's rows
 * on the same weekday with overlapping validity never overlap in time (across branches too).
 */
export function availabilityViolations(
  rows: AvailabilityRow[],
  hoursByBranch: Map<string, Session[]>,
): RuleViolation[] {
  const out: RuleViolation[] = [];
  rows.forEach((r, i) => {
    const sessions = (hoursByBranch.get(r.branchId) ?? []).filter((s) => s.weekday === r.weekday);
    const inside = sessions.some(
      (s) => minutes(s.opensAt) <= minutes(r.startsAt) && minutes(r.endsAt) <= minutes(s.closesAt),
    );
    if (!inside)
      out.push({ index: i, field: 'startsAt', message: 'Outside the branch working hours on this day.' });
    rows.forEach((o, j) => {
      if (
        j < i &&
        o.weekday === r.weekday &&
        datesOverlap(o, r) &&
        minutes(o.startsAt) < minutes(r.endsAt) &&
        minutes(r.startsAt) < minutes(o.endsAt)
      )
        out.push({ index: i, field: 'startsAt', message: `Overlaps row ${j + 1} on the same day.` });
    });
  });
  return out;
}
