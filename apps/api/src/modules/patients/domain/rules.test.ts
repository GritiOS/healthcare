import { describe, expect, it } from 'vitest';
import {
  birthYearsMatch,
  duplicateScore,
  estimatedBirthDate,
  normalizeIdentifier,
  safeFileName,
  sniffContentType,
} from './rules';

describe('patient rules', () => {
  it('estimates birth dates from an age (PT-03)', () => {
    const today = new Date('2026-03-31T10:00:00Z');
    expect(estimatedBirthDate(40, 0, today)).toBe('1986-03-31');
    expect(estimatedBirthDate(0, 1, today)).toBe('2026-02-28');
    expect(estimatedBirthDate(2, 11, today)).toBe('2023-04-30');
  });

  it('normalizes identifiers', () => {
    expect(normalizeIdentifier('abha_number', '12345678901234')).toBe('12-3456-7890-1234');
    expect(normalizeIdentifier('pan', 'abcde 1234f')).toBe('ABCDE1234F');
    expect(normalizeIdentifier('abha_address', 'Ravi@ABDM')).toBe('ravi@abdm');
  });

  it('scores duplicates (PT-03)', () => {
    const none = { identifier: false, mobile: false, nameSimilarity: 0, birthYear: null, sex: null };
    expect(duplicateScore({ ...none, identifier: true })?.reasons).toEqual(['identifier']);
    expect(duplicateScore({ ...none, mobile: true })).toBeNull();
    expect(duplicateScore({ ...none, mobile: true, nameSimilarity: 0.6 })?.reasons).toEqual([
      'mobile',
      'name',
    ]);
    expect(duplicateScore({ ...none, nameSimilarity: 0.6, birthYear: true, sex: true })?.score).toBe(55);
    expect(duplicateScore({ ...none, nameSimilarity: 0.6, birthYear: false })).toBeNull();
    expect(duplicateScore({ ...none, nameSimilarity: 0.9 })?.reasons).toEqual(['name']);
    expect(duplicateScore({ ...none, nameSimilarity: 0.9, birthYear: true, sex: false })).toBeNull();
    expect(birthYearsMatch('1980-01-01', false, '1982-01-01', false)).toBe(false);
    expect(birthYearsMatch('1980-01-01', true, '1982-01-01', false)).toBe(true);
  });

  it('sniffs content types from bytes (PT-07)', () => {
    expect(sniffContentType(Buffer.from('%PDF-1.7\n'))).toBe('application/pdf');
    expect(sniffContentType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffContentType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe(
      'image/png',
    );
    expect(sniffContentType(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(sniffContentType(Buffer.from('<html>'))).toBeNull();
    expect(safeFileName('../../etc/report.exe', 'application/pdf')).toBe('.._.._etc_report.pdf');
    expect(safeFileName('scan.JPG', 'image/jpeg')).toBe('scan.jpg');
  });
});
