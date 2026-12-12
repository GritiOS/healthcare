import { describe, expect, it } from 'vitest';
import { prescribedUnits, taxOn } from './rules';

describe('inventory rules', () => {
  it('reads whole units from a prescribed quantity', () => {
    expect(prescribedUnits('10')).toBe(10);
    expect(prescribedUnits(' 15 tablets')).toBe(15);
    expect(prescribedUnits('1 strip')).toBe(1);
    expect(prescribedUnits('1.5 ml')).toBeNull();
    expect(prescribedUnits('one bottle')).toBeNull();
    expect(prescribedUnits(undefined)).toBeNull();
  });
  it('rounds tax half up', () => {
    expect(taxOn(10000, 1200)).toBe(1200);
    expect(taxOn(125, 1200)).toBe(15);
  });
});
