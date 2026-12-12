import { describe, expect, it } from 'vitest';
import { canonicalJson, checkTemplateAnswers, contentHash } from './rules';
import type { TemplateDefinition } from '@hms/contracts';

const def: TemplateDefinition = {
  sections: [
    {
      id: 'exam',
      title: 'Examination',
      fields: [
        { id: 'site', label: 'Site', type: 'select', required: true, options: ['Left', 'Right'] },
        { id: 'size', label: 'Size', type: 'number', required: false, min: 0, max: 10 },
        { id: 'signs', label: 'Signs', type: 'multiselect', required: false, options: ['A', 'B'] },
        { id: 'seen', label: 'Seen', type: 'checkbox', required: false },
        { id: 'on', label: 'On', type: 'date', required: false },
      ],
    },
  ],
};

describe('canonical content hash', () => {
  it('ignores key order and undefined values', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, 2], c: 'x' }, z: undefined })).toBe(
      '{"a":{"c":"x","d":[1,2]},"b":1}',
    );
    expect(contentHash({ a: 1, b: 2 })).toBe(contentHash({ b: 2, a: 1 }));
    expect(contentHash({ a: 1 })).not.toBe(contentHash({ a: 2 }));
  });
});

describe('template answers', () => {
  it('lets drafts leave required fields empty but not signed notes', () => {
    expect(checkTemplateAnswers(def, {}, false)).toEqual([]);
    expect(checkTemplateAnswers(def, {}, true).map((p) => p.code)).toEqual(['required']);
  });
  it('checks types, limits, options and unknown fields', () => {
    const codes = checkTemplateAnswers(
      def,
      { site: 'Middle', size: 11, signs: ['A', 'C'], seen: 'yes', on: '12/01/2026', extra: 1 },
      false,
    ).map((p) => p.field);
    expect(codes).toEqual([
      'content.values.site',
      'content.values.size',
      'content.values.signs',
      'content.values.seen',
      'content.values.on',
      'content.values.extra',
    ]);
    expect(
      checkTemplateAnswers(def, { site: 'Left', size: 3, signs: ['B'], seen: true, on: '2026-12-01' }, true),
    ).toEqual([]);
  });
});
