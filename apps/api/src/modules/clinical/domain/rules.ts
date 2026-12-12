import { createHash } from 'node:crypto';
import type { TemplateDefinition } from '@hms/contracts';

export interface FieldProblem {
  field: string;
  code: string;
  message: string;
}

/** JSON with object keys sorted, so the same content always hashes the same (CD-02). */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value as Record<string, unknown>)
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

export const contentHash = (content: unknown) =>
  createHash('sha256').update(canonicalJson(content)).digest('hex');

const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const empty = (v: unknown) =>
  v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

/**
 * Checks template answers against the template version (CD-05). Drafts may leave required fields empty;
 * signing (`complete`) may not.
 */
export function checkTemplateAnswers(
  definition: TemplateDefinition,
  values: Record<string, unknown>,
  complete: boolean,
): FieldProblem[] {
  const problems: FieldProblem[] = [];
  const known = new Set<string>();
  for (const section of definition.sections)
    for (const f of section.fields) {
      known.add(f.id);
      const v = values[f.id];
      const field = `content.values.${f.id}`;
      if (empty(v)) {
        if (complete && f.required)
          problems.push({ field, code: 'required', message: `${f.label} is required.` });
        continue;
      }
      const bad = (message: string) => problems.push({ field, code: 'invalid', message });
      switch (f.type) {
        case 'text':
        case 'textarea':
          if (typeof v !== 'string' || v.length > (f.type === 'text' ? 2000 : 10_000))
            bad(`${f.label}: enter text.`);
          break;
        case 'number':
          if (typeof v !== 'number' || !Number.isFinite(v)) bad(`${f.label}: enter a number.`);
          else if ((f.min !== undefined && v < f.min) || (f.max !== undefined && v > f.max))
            bad(`${f.label}: must be between ${f.min ?? '…'} and ${f.max ?? '…'}.`);
          break;
        case 'select':
          if (typeof v !== 'string' || !f.options?.includes(v)) bad(`${f.label}: choose one of the options.`);
          break;
        case 'multiselect':
          if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !f.options?.includes(x)))
            bad(`${f.label}: choose from the options.`);
          break;
        case 'checkbox':
          if (typeof v !== 'boolean') bad(`${f.label}: must be yes or no.`);
          break;
        case 'date':
          if (typeof v !== 'string' || !isoDate.test(v)) bad(`${f.label}: enter a date.`);
          break;
      }
    }
  for (const k of Object.keys(values))
    if (!known.has(k))
      problems.push({
        field: `content.values.${k}`,
        code: 'unknown',
        message: 'Not a field of this template.',
      });
  return problems;
}
