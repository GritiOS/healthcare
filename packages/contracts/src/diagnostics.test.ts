import { describe, expect, it } from 'vitest';
import {
  deltaCheck,
  fallbackLabDefinition,
  labDefinitionSchema,
  labFlag,
  labParameterSchema,
  pickRange,
  radiologyDefinitionSchema,
  rangeText,
} from './diagnostics';

// Sample numbers only (no clinical content is shipped; organizations enter their own limits).
const param = labParameterSchema.parse({
  code: 'P1',
  name: 'Parameter one',
  type: 'numeric',
  unit: 'u',
  ranges: [
    { sex: 'any', low: 10, high: 20 },
    { sex: 'female', low: 8, high: 18 },
    { sex: 'any', ageToDays: 365, low: 1, high: 5 },
  ],
  criticalLow: 2,
  criticalHigh: 40,
  deltaPercent: 50,
});

describe('reference range selection', () => {
  it('prefers a sex-specific range, then the narrowest age band', () => {
    expect(pickRange(param.ranges, 'female', 10_000)).toMatchObject({ low: 8, high: 18 });
    expect(pickRange(param.ranges, 'male', 10_000)).toMatchObject({ low: 10, high: 20 });
    expect(pickRange(param.ranges, 'male', 100)).toMatchObject({ low: 1, high: 5 });
    expect(pickRange(param.ranges, 'unknown', null)).toMatchObject({ low: 10, high: 20 });
    expect(pickRange([], 'male', 100)).toBeNull();
  });
  it('prints the range', () => {
    expect(rangeText({ sex: 'any', low: 1, high: 2 })).toBe('1 – 2');
    expect(rangeText({ sex: 'any', high: 2 })).toBe('≤ 2');
    expect(rangeText({ sex: 'any', text: 'Negative' })).toBe('Negative');
    expect(rangeText(null)).toBeNull();
  });
});

describe('flags', () => {
  const r = pickRange(param.ranges, 'male', 10_000);
  it('flags low, high and critical values against the organization limits', () => {
    expect(labFlag(param, 15, r)).toBeNull();
    expect(labFlag(param, 9, r)).toBe('low');
    expect(labFlag(param, 21, r)).toBe('high');
    expect(labFlag(param, 2, r)).toBe('critical_low');
    expect(labFlag(param, 45, r)).toBe('critical_high');
    expect(labFlag(param, null, r)).toBeNull();
  });
  it('flags a choice that differs from the expected text', () => {
    const choice = labParameterSchema.parse({
      code: 'C',
      name: 'Choice',
      type: 'choice',
      choices: ['Negative', 'Positive'],
      ranges: [{ text: 'Negative' }],
    });
    expect(labFlag(choice, 'Positive', choice.ranges[0]!)).toBe('abnormal');
    expect(labFlag(choice, 'negative', choice.ranges[0]!)).toBeNull();
  });
  it('reports a delta beyond the limit', () => {
    expect(deltaCheck(param, 16, 10)).toBe(60);
    expect(deltaCheck(param, 12, 10)).toBeNull();
    expect(deltaCheck(param, 12, null)).toBeNull();
  });
});

describe('definitions', () => {
  it('validates parameters', () => {
    expect(labParameterSchema.safeParse({ code: 'X', name: 'x', type: 'choice', ranges: [] }).success).toBe(
      false,
    );
    expect(labParameterSchema.safeParse({ code: 'X', name: 'x', type: 'text', criticalLow: 1 }).success).toBe(
      false,
    );
    expect(
      labParameterSchema.safeParse({ code: 'X', name: 'x', type: 'numeric', ranges: [{ low: 5, high: 1 }] })
        .success,
    ).toBe(false);
    expect(
      labDefinitionSchema.safeParse({
        kind: 'lab',
        sampleType: 'Blood',
        parameters: [
          { code: 'A', name: 'a', type: 'text' },
          { code: 'A', name: 'b', type: 'text' },
        ],
      }).success,
    ).toBe(false);
    expect(
      radiologyDefinitionSchema.safeParse({ kind: 'radiology', sections: [{ key: 'Bad Key', label: 'x' }] })
        .success,
    ).toBe(false);
  });
  it('falls back to one free-text result from the service fields', () => {
    const d = fallbackLabDefinition({ sampleType: null, resultUnit: 'mg/dL', referenceRange: 'per lab' });
    expect(d.sampleType).toBe('Sample');
    expect(d.parameters[0]).toMatchObject({ code: 'RESULT', type: 'text', unit: 'mg/dL' });
    expect(labDefinitionSchema.safeParse(d).success).toBe(true);
  });
});
