/**
 * HL7 v2 for laboratory analyzers (Phase 16D, R16-42): reading ORU^R01 result messages, answering with an ACK, and
 * writing ORM^O01 work lists. Only the segments and fields analyzers use for results are read (MSH, PID, OBR, SPM,
 * OBX); the rest of the message is ignored.
 */

export class Hl7Error extends Error {}

export interface Hl7Observation {
  setId: string;
  valueType: string;
  code: string;
  text: string;
  value: string;
  units: string | null;
  range: string | null;
  flags: string | null;
  status: string | null;
}
export interface Hl7Result {
  sendingApplication: string;
  sendingFacility: string;
  messageType: string;
  controlId: string;
  version: string;
  /** Specimen barcodes found in the message, most specific first (SPM-2, OBR-3, OBR-2). */
  specimenNumbers: string[];
  observations: Hl7Observation[];
}

interface Encoding {
  field: string;
  component: string;
  repetition: string;
  escape: string;
  subcomponent: string;
}

/** Removes MLLP framing (start block 0x0B, end block 0x1C 0x0D) and normalises segment separators. */
export function unframe(message: string): string[] {
  const START = String.fromCharCode(0x0b);
  const END = String.fromCharCode(0x1c);
  let text = message.startsWith(START) ? message.slice(1) : message;
  const end = text.lastIndexOf(END);
  if (end >= 0 && /^[\r\n]*$/.test(text.slice(end + 1))) text = text.slice(0, end);
  return text
    .split(/\r\n|\r|\n/)
    .map((s) => s.trimEnd())
    .filter((s) => s.length > 0);
}

function unescape(v: string, e: Encoding): string {
  if (!v.includes(e.escape)) return v;
  const esc = e.escape.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return v.replace(new RegExp(`${esc}([FSTRE])${esc}`, 'g'), (_m, c: string) =>
    c === 'F'
      ? e.field
      : c === 'S'
        ? e.component
        : c === 'T'
          ? e.subcomponent
          : c === 'R'
            ? e.repetition
            : e.escape,
  );
}

/** Reads an ORU^R01 message; refuses anything else (AR). */
export function parseOru(message: string): Hl7Result {
  const segments = unframe(message);
  const msh = segments[0];
  if (!msh?.startsWith('MSH') || msh.length < 8) throw new Hl7Error('The message does not start with MSH.');
  const e: Encoding = {
    field: msh[3]!,
    component: msh[4] ?? '^',
    repetition: msh[5] ?? '~',
    escape: msh[6] ?? '\\',
    subcomponent: msh[7] ?? '&',
  };
  const split = (s: string) => s.split(e.field);
  const comp = (v: string | undefined, i = 0) =>
    unescape((v ?? '').split(e.repetition)[0]!.split(e.component)[i] ?? '', e);
  // MSH-1 is the separator itself, so MSH-n is at index n-1.
  const h = split(msh);
  const messageType = `${comp(h[8], 0)}^${comp(h[8], 1)}`;
  if (messageType !== 'ORU^R01')
    throw new Hl7Error(`Expected an ORU^R01 result message, got ${messageType}.`);
  const controlId = comp(h[9]);
  if (!controlId) throw new Hl7Error('MSH-10 (message control id) is empty.');
  const numbers: string[] = [];
  const observations: Hl7Observation[] = [];
  for (const s of segments.slice(1)) {
    const f = split(s);
    const id = f[0];
    if (id === 'SPM') {
      const n = comp(f[2], 0) || comp(f[2], 1);
      if (n) numbers.unshift(n);
    } else if (id === 'OBR') {
      for (const n of [comp(f[3]), comp(f[2])]) if (n) numbers.push(n);
    } else if (id === 'OBX') {
      const valueType = comp(f[2]);
      const raw = (f[5] ?? '').split(e.repetition)[0]!;
      const parts = raw.split(e.component).map((x) => unescape(x, e));
      // Coded values carry the text in the second component; structured numerics are joined as written.
      const value =
        valueType === 'CE' || valueType === 'CWE'
          ? parts[1] || parts[0] || ''
          : valueType === 'SN'
            ? parts.join('')
            : unescape(raw, e);
      observations.push({
        setId: comp(f[1]),
        valueType,
        code: comp(f[3], 0),
        text: comp(f[3], 1),
        value: value.trim(),
        units: comp(f[6]) || null,
        range: comp(f[7]) || null,
        flags: comp(f[8]) || null,
        status: comp(f[11]) || null,
      });
    }
  }
  return {
    sendingApplication: comp(h[2]),
    sendingFacility: comp(h[3]),
    messageType,
    controlId,
    version: comp(h[11]),
    specimenNumbers: [...new Set(numbers)],
    observations,
  };
}

/** HL7 timestamp in UTC: YYYYMMDDHHMMSS+0000. */
export function hl7Time(d: Date): string {
  return `${d.toISOString().replace(/[-:T]/g, '').slice(0, 14)}+0000`;
}
const escape = (v: string) =>
  v
    .replace(/\\/g, '\\E\\')
    .replace(/\|/g, '\\F\\')
    .replace(/\^/g, '\\S\\')
    .replace(/&/g, '\\T\\')
    .replace(/~/g, '\\R\\')
    .replace(/[\r\n]+/g, ' ');

/** The acknowledgement: AA accepted, AE taken with errors (e.g. no matching specimen), AR refused. */
export function ack(input: {
  code: 'AA' | 'AE' | 'AR';
  controlId: string;
  text: string;
  to?: { application: string; facility: string };
  facility: string;
  at: Date;
  id: string;
}): string {
  return [
    `MSH|^~\\&|HMS|${escape(input.facility)}|${escape(input.to?.application ?? '')}|${escape(input.to?.facility ?? '')}|${hl7Time(input.at)}||ACK^R01^ACK|${input.id}|P|2.5.1`,
    `MSA|${input.code}|${escape(input.controlId)}|${escape(input.text.slice(0, 80))}`,
  ].join('\r');
}

export interface WorklistOrder {
  specimenNumber: string;
  orderNumber: string;
  collectedAt: Date;
  patient: { uhid: string; name: string; birthDate: string | null; sex: string };
  tests: { code: string; name: string }[];
}
const SEX: Record<string, string> = { male: 'M', female: 'F', other: 'O', unknown: 'U' };

/** ORM^O01 messages (one per specimen) asking the analyzer to run its mapped tests. */
export function ormMessages(input: {
  facility: string;
  analyzer: string;
  orders: WorklistOrder[];
  at: Date;
  id: (i: number) => string;
}): string[] {
  return input.orders.map((o, i) =>
    [
      `MSH|^~\\&|HMS|${escape(input.facility)}|${escape(input.analyzer)}||${hl7Time(input.at)}||ORM^O01^ORM_O01|${input.id(i)}|P|2.5.1`,
      `PID|1||${escape(o.patient.uhid)}^^^HMS^MR||${escape(o.patient.name)}||${o.patient.birthDate?.replace(/-/g, '') ?? ''}|${SEX[o.patient.sex] ?? 'U'}`,
      `ORC|NW|${escape(o.orderNumber)}|${escape(o.specimenNumber)}||||||${hl7Time(input.at)}`,
      ...o.tests.map(
        (t, n) =>
          `OBR|${n + 1}|${escape(o.orderNumber)}|${escape(o.specimenNumber)}|${escape(t.code)}^${escape(t.name)}|||${hl7Time(o.collectedAt)}`,
      ),
    ].join('\r'),
  );
}
