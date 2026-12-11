import type { Address } from '@hms/contracts';
import { addressSchema } from '@hms/contracts';
import { Field, Input } from '@hms/ui';
import { UseFormReturn } from 'react-hook-form';
import { z } from 'zod';

export const formatAddress = (a: Address | null | undefined) =>
  a ? [a.line1, a.line2, a.city, a.district, a.state, a.postalCode].filter(Boolean).join(', ') : '—';

export const optionalAddressSchema = addressSchema.optional();
export type AddressForm = z.input<typeof addressSchema>;

/** Address inputs bound to `prefix` in a react-hook-form form. */
export function AddressFields({ form, prefix }: { form: UseFormReturn<never>; prefix: string }) {
  const f = form as unknown as UseFormReturn<Record<string, Record<string, string>>>;
  const err = (k: string) =>
    (f.formState.errors[prefix] as Record<string, { message?: string }> | undefined)?.[k]?.message;
  const reg = (k: string) => f.register(`${prefix}.${k}` as never);
  return (
    <fieldset className="grid gap-4 sm:grid-cols-2">
      <legend className="mb-2 text-sm font-semibold text-slate-800">Address</legend>
      <div className="sm:col-span-2">
        <Field label="Address line 1" error={err('line1')}>
          {(p) => <Input {...p} {...reg('line1')} autoComplete="address-line1" />}
        </Field>
      </div>
      <div className="sm:col-span-2">
        <Field label="Address line 2 (optional)" error={err('line2')}>
          {(p) => <Input {...p} {...reg('line2')} autoComplete="address-line2" />}
        </Field>
      </div>
      <Field label="City" error={err('city')}>
        {(p) => <Input {...p} {...reg('city')} autoComplete="address-level2" />}
      </Field>
      <Field label="District (optional)" error={err('district')}>
        {(p) => <Input {...p} {...reg('district')} />}
      </Field>
      <Field label="State" error={err('state')}>
        {(p) => <Input {...p} {...reg('state')} autoComplete="address-level1" />}
      </Field>
      <Field label="PIN code" error={err('postalCode')}>
        {(p) => <Input {...p} {...reg('postalCode')} inputMode="numeric" autoComplete="postal-code" />}
      </Field>
    </fieldset>
  );
}
