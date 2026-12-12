import { describe, expect, it } from 'vitest';
import { code128Bars, code128Values, CODE128_PATTERNS } from './code128';

describe('Code 128 B', () => {
  it('has 107 patterns of 11 modules (stop 13)', () => {
    expect(CODE128_PATTERNS).toHaveLength(107);
    CODE128_PATTERNS.forEach((p, i) =>
      expect(
        [...p].reduce((s, w) => s + Number(w), 0),
        `pattern ${i}`,
      ).toBe(i === 106 ? 13 : 11),
    );
    expect(new Set(CODE128_PATTERNS).size).toBe(107);
  });
  it('encodes with start B, the modulo-103 checksum and stop', () => {
    // 104 + 48·1 + 42·2 + 42·3 + 17·4 + 18·5 + 19·6 + 35·7 = 879; 879 mod 103 = 55.
    expect(code128Values('PJJ123C')).toEqual([104, 48, 42, 42, 17, 18, 19, 35, 55, 106]);
  });
  it('produces bars that fit the symbol width', () => {
    const { bars, modules } = code128Bars('MB/SP/2612/000001');
    expect(modules).toBe(11 * (17 + 2) + 13 + 0);
    expect(bars.every(([x, w]) => x + w <= modules)).toBe(true);
    expect(() => code128Values('é')).toThrow();
  });
});
