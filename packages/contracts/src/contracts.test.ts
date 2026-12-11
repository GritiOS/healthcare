import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { addressSchema, emailSchema, entityCodeSchema, gstinSchema, nameSchema } from './common';
import { friendlyErrors } from './messages';
import { SETTING_DEFINITIONS } from './settings';
import { registerTenantSchema, tenantSlugSchema, updateTenantSchema } from './tenants';

describe('common validation', () => {
  it('normalizes and validates GSTIN format', () => {
    expect(gstinSchema.parse(' 27aapfu0939f1zv ')).toBe('27AAPFU0939F1ZV');
    expect(gstinSchema.safeParse('27AAPFU0939F1Z').success).toBe(false);
  });
  it('requires a 6-digit PIN code for Indian addresses only', () => {
    const base = { line1: '1 Road', city: 'Pune', state: 'Maharashtra' };
    expect(addressSchema.safeParse({ ...base, postalCode: '411001' }).success).toBe(true);
    expect(addressSchema.safeParse({ ...base, postalCode: '011001' }).success).toBe(false);
    expect(addressSchema.safeParse({ ...base, postalCode: 'SW1A 1AA', country: 'gb' }).success).toBe(true);
  });
  it('uppercases entity codes and rejects bad characters', () => {
    expect(entityCodeSchema.parse('blr-1')).toBe('BLR-1');
    expect(entityCodeSchema.safeParse('B').success).toBe(false);
    expect(entityCodeSchema.safeParse('BLR_1').success).toBe(false);
  });
  it('validates tenant slugs', () => {
    expect(tenantSlugSchema.parse('Sunrise-Clinic')).toBe('sunrise-clinic');
    expect(tenantSlugSchema.safeParse('ab').success).toBe(false);
  });
});

describe('update contracts', () => {
  it('reject unknown fields instead of silently ignoring them', () => {
    expect(updateTenantSchema.safeParse({ displayName: 'Ok Name', status: 'active' }).success).toBe(false);
    expect(updateTenantSchema.safeParse({}).success).toBe(false);
  });
  it('registration requires organization, hospital and branch', () => {
    expect(registerTenantSchema.safeParse({ slug: 'abc', customerCategory: 'hospital' }).success).toBe(false);
  });
});

describe('setting definitions', () => {
  it.each(SETTING_DEFINITIONS.map((d) => [d.key, d] as const))(
    '%s default passes its own schema',
    (_k, def) => {
      expect(def.schema.safeParse(def.defaultValue).success).toBe(true);
      expect(def.scopes.length).toBeGreaterThan(0);
    },
  );
  it('keys are unique', () => {
    const keys = SETTING_DEFINITIONS.map((d) => d.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('friendly validation messages', () => {
  const msg = (schema: z.ZodType, value: unknown) =>
    schema.safeParse(value, { error: friendlyErrors }).error?.issues[0]?.message;
  it('explains rules in plain language', () => {
    expect(msg(nameSchema, 'A')).toBe('Enter at least 2 characters.');
    expect(msg(nameSchema, undefined)).toBe('This field is required.');
    expect(msg(emailSchema, 'nope')).toBe('Enter a valid email address.');
    expect(msg(z.enum(['a', 'b']), 'c')).toBe('Choose one of the listed options.');
  });
  it('keeps schema-specific messages', () => {
    expect(msg(gstinSchema, 'X')).toBe('Invalid GSTIN format.');
  });
});
