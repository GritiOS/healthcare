import type { PrescriptionAlert, PrescriptionItemInput } from '@hms/contracts';
import type { FieldProblem } from './rules';

/** Schedules that cannot be prescribed electronically until the legal rules are validated (P11-1, RX-04). */
export const CONTROLLED_SCHEDULES = new Set(['X', 'narcotic']);

export interface AllergyFact {
  substance: string;
  medicineId: string | null;
  category: string;
}
export interface MedicineFact {
  genericName: string;
  brandName: string | null;
  schedule: string;
}

const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Safety checks of a prescription against the patient's record (R11-5). These are record matches, not clinical
 * advice: the same medicine as an allergy, or the allergy's substance written in the medicine's name; the same
 * generic twice; an unknown allergy status; and controlled medicines (P11-1).
 */
export function prescriptionAlerts(
  items: PrescriptionItemInput[],
  allergyStatus: string,
  allergies: AllergyFact[],
  medicines: Map<string, MedicineFact>,
): PrescriptionAlert[] {
  const alerts: PrescriptionAlert[] = [];
  const relevant = allergies.filter((a) => a.category === 'medication' || a.category === 'other');
  items.forEach((item, i) => {
    const med = item.medicineId ? medicines.get(item.medicineId) : undefined;
    const names = [item.genericName, item.brandName, med?.genericName, med?.brandName]
      .map(norm)
      .filter(Boolean);
    for (const a of relevant) {
      const substance = norm(a.substance);
      const sameMedicine = !!a.medicineId && a.medicineId === item.medicineId;
      const nameMatch = substance.length >= 3 && names.some((n) => n.includes(substance));
      if (sameMedicine || nameMatch)
        alerts.push({
          kind: 'allergy',
          item: i,
          message: `${item.genericName}: the patient has a recorded allergy to ${a.substance}.`,
          blocking: true,
        });
    }
    if (med && CONTROLLED_SCHEDULES.has(med.schedule))
      alerts.push({
        kind: 'controlled',
        item: i,
        message: `${item.genericName} is a Schedule ${med.schedule === 'narcotic' ? 'narcotic' : med.schedule} medicine and cannot be prescribed electronically. Write it by hand.`,
        blocking: true,
      });
  });
  const seen = new Map<string, number>();
  items.forEach((item, i) => {
    const key = norm(item.genericName);
    if (seen.has(key))
      alerts.push({
        kind: 'duplicate',
        item: i,
        message: `${item.genericName} appears more than once (line ${seen.get(key)! + 1}).`,
        blocking: false,
      });
    else seen.set(key, i);
  });
  if (allergyStatus === 'unknown')
    alerts.push({
      kind: 'allergy_status_unknown',
      item: null,
      message: 'The patient’s allergy status has not been recorded.',
      blocking: false,
    });
  return alerts;
}

export interface DiagnosisFact {
  type: 'primary' | 'secondary';
  coded: boolean;
}

/** RX-05: at least one entry, exactly one primary, and codes when the organization requires them. */
export function diagnosisProblems(entries: DiagnosisFact[], codingRequired: boolean): FieldProblem[] {
  const problems: FieldProblem[] = [];
  if (!entries.length)
    return [
      { field: 'content.entries', code: 'empty', message: 'Add at least one diagnosis before signing.' },
    ];
  const primaries = entries.filter((e) => e.type === 'primary').length;
  if (primaries !== 1)
    problems.push({
      field: 'content.entries',
      code: 'primary',
      message: primaries ? 'Only one diagnosis can be primary.' : 'Mark one diagnosis as primary.',
    });
  if (codingRequired)
    entries.forEach((e, i) => {
      if (!e.coded)
        problems.push({
          field: `content.entries.${i}.text`,
          code: 'coding_required',
          message: 'Your organization requires a code or a list term for each diagnosis.',
        });
    });
  return problems;
}
