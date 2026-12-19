import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { csv, zip } from './zip';

/** Reads the archive back through its central directory, as an unzip tool does. */
function unzip(buf: Buffer) {
  const end = buf.length - 22;
  expect(buf.readUInt32LE(end)).toBe(0x06054b50);
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const out: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50);
    const size = buf.readUInt32LE(p + 20);
    const nameLength = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLength).toString('utf8');
    const start = local + 30 + buf.readUInt16LE(local + 26);
    out[name] = inflateRawSync(buf.subarray(start, start + size)).toString('utf8');
    p += 46 + nameLength;
  }
  return out;
}

describe('organization export files (R16-24)', () => {
  it('builds a ZIP that reads back entry by entry', () => {
    const files = unzip(
      zip([
        { name: 'patients.csv', data: Buffer.from('a,b\r\n1,2\r\n') },
        { name: 'räume/notes.txt', data: Buffer.from('x'.repeat(10_000)) },
      ]),
    );
    expect(files['patients.csv']).toBe('a,b\r\n1,2\r\n');
    expect(files['räume/notes.txt']).toHaveLength(10_000);
  });

  it('quotes text and neutralises formulas in CSV', () => {
    const text = csv(
      ['Name', 'Amount'],
      [
        ['=HYPERLINK("x")', 12.5],
        ['Ravi "R"', null],
      ],
    ).toString('utf8');
    expect(text).toBe('\ufeff"Name","Amount"\r\n"\'=HYPERLINK(""x"")",12.5\r\n"Ravi ""R""",\r\n');
  });
});
