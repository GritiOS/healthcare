import { describe, expect, it } from 'vitest';
import { diagnosisProblems, prescriptionAlerts } from './prescription';

describe('prescription safety checks (R11-5)', () => {
  const meds = new Map([
    ['m1', { genericName: 'Amoxicillin', brandName: 'Moxa', schedule: 'H' }],
    ['m2', { genericName: 'Morphine', brandName: null, schedule: 'narcotic' }],
  ]);
  it('matches allergies by medicine and by substance in the name', () => {
    const a = prescriptionAlerts(
      [{ genericName: 'Amoxicillin', medicineId: 'm1' }, { genericName: 'Co-amoxiclav' }],
      'has_allergies',
      [
        { substance: 'Amoxicillin', medicineId: 'm1', category: 'medication' },
        { substance: 'amox', medicineId: null, category: 'medication' },
        { substance: 'Peanut', medicineId: null, category: 'food' },
      ],
      meds,
    );
    expect(a.filter((x) => x.kind === 'allergy').map((x) => x.item)).toEqual([0, 0, 1]);
    expect(a.every((x) => x.blocking)).toBe(true);
  });
  it('flags duplicates, unknown allergy status and controlled medicines', () => {
    const a = prescriptionAlerts(
      [
        { genericName: 'Paracetamol' },
        { genericName: ' paracetamol ' },
        { genericName: 'Morphine', medicineId: 'm2' },
      ],
      'unknown',
      [],
      meds,
    );
    expect(a.map((x) => [x.kind, x.item, x.blocking])).toEqual([
      ['controlled', 2, true],
      ['duplicate', 1, false],
      ['allergy_status_unknown', null, false],
    ]);
  });
});

describe('diagnosis signing rules (RX-05)', () => {
  it('needs one primary and codes when required', () => {
    expect(diagnosisProblems([], false).map((p) => p.code)).toEqual(['empty']);
    expect(diagnosisProblems([{ type: 'secondary', coded: true }], false).map((p) => p.code)).toEqual([
      'primary',
    ]);
    expect(
      diagnosisProblems(
        [
          { type: 'primary', coded: true },
          { type: 'primary', coded: false },
        ],
        true,
      ).map((p) => p.field),
    ).toEqual(['content.entries', 'content.entries.1.text']);
    expect(diagnosisProblems([{ type: 'primary', coded: false }], false)).toEqual([]);
  });
});
