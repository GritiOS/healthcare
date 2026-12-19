import { describe, expect, it } from 'vitest';
import { ack, Hl7Error, hl7Time, ormMessages, parseOru, unframe } from './hl7';

const ORU = [
  'MSH|^~\\&|XL200|MAIN LAB|HMS|CITY|20261219101500||ORU^R01^ORU_R01|MSG0001|P|2.5.1',
  'PID|1||UH-000123^^^HMS^MR||TEST^PATIENT',
  'OBR|1|ORD-1|S-0001|CBC^Complete blood count|||20261219093000',
  'OBX|1|NM|WBC^White cells||7.5|10*3/uL|4.0-11.0|N|||F',
  'OBX|2|NM|HB^Haemoglobin||10.1|g/dL|12-16|L|||F',
  'OBX|3|ST|COMMENT^Note||Lipaemic \\T\\ haemolysed||||||F',
  'OBX|4|NM|PLT^Platelets||||||||X',
].join('\r');

describe('HL7 v2 laboratory interface', () => {
  it('reads an ORU^R01 message: control id, specimen numbers and observations', () => {
    const m = parseOru(ORU);
    expect(m.messageType).toBe('ORU^R01');
    expect(m.controlId).toBe('MSG0001');
    expect(m.sendingApplication).toBe('XL200');
    expect(m.specimenNumbers).toEqual(['S-0001', 'ORD-1']);
    expect(m.observations.map((o) => [o.code, o.value, o.units, o.flags, o.status])).toEqual([
      ['WBC', '7.5', '10*3/uL', 'N', 'F'],
      ['HB', '10.1', 'g/dL', 'L', 'F'],
      ['COMMENT', 'Lipaemic & haemolysed', null, null, 'F'],
      ['PLT', '', null, null, 'X'],
    ]);
  });

  it('takes the specimen from SPM first and removes MLLP framing and line feeds', () => {
    const framed = `\u000b${ORU.replace(/\r/g, '\n').replace('OBR|', 'SPM|1|BAR-77||BLD\nOBR|')}\u001c\r`;
    expect(unframe(framed)[0]).toMatch(/^MSH/);
    expect(parseOru(framed).specimenNumbers[0]).toBe('BAR-77');
  });

  it('reads coded values by their text', () => {
    const m = parseOru(`${ORU.split('\r')[0]}\rOBX|1|CWE|BG^Blood group||POS^Positive||||||F`);
    expect(m.observations[0]!.value).toBe('Positive');
  });

  it('refuses messages that are not results', () => {
    expect(() => parseOru('PID|1')).toThrow(Hl7Error);
    expect(() => parseOru(ORU.replace('ORU^R01', 'ADT^A01'))).toThrow(/ADT\^A01/);
    expect(() => parseOru(ORU.replace('MSG0001', ''))).toThrow(/control id/);
  });

  it('acknowledges with MSA and writes ORM^O01 work lists with escaped text', () => {
    const at = new Date('2026-12-19T10:15:00Z');
    expect(hl7Time(at)).toBe('20261219101500+0000');
    const a = ack({
      code: 'AE',
      controlId: 'MSG0001',
      text: 'No specimen S-9',
      facility: 'City|Lab',
      at,
      id: 'A1',
    }).split('\r');
    expect(a[0]).toContain('|City\\F\\Lab|');
    expect(a[1]).toBe('MSA|AE|MSG0001|No specimen S-9');
    const [orm] = ormMessages({
      facility: 'Main',
      analyzer: 'XL200',
      at,
      id: (i) => `W${i}`,
      orders: [
        {
          specimenNumber: 'S-0001',
          orderNumber: 'ORD-1',
          collectedAt: at,
          patient: { uhid: 'UH-1', name: 'Asha ^ Rao', birthDate: '1990-02-01', sex: 'female' },
          tests: [{ code: 'WBC', name: 'White cells' }],
        },
      ],
    });
    const seg = orm!.split('\r');
    expect(seg[0]).toContain('ORM^O01^ORM_O01|W0|');
    expect(seg[1]).toBe('PID|1||UH-1^^^HMS^MR||Asha \\S\\ Rao||19900201|F');
    expect(seg[3]).toBe('OBR|1|ORD-1|S-0001|WBC^White cells|||20261219101500+0000');
  });
});
