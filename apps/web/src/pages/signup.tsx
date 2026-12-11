import { signupSchema } from '@hms/contracts';
import {
  Alert,
  applyServerErrors,
  AuthLayout,
  Button,
  Field,
  Input,
  Select,
  useAuth,
  useZodForm,
} from '@hms/ui';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';

const CATEGORIES = [
  ['individual_doctor', 'Individual doctor'],
  ['small_clinic', 'Small clinic'],
  ['multispecialty_clinic', 'Multi-specialty clinic'],
  ['hospital', 'Hospital'],
  ['enterprise', 'Hospital group'],
] as const;

/** Self-service trial: creates the organization and emails the owner an invitation to set a password. */
export function SignupPage() {
  const { api } = useAuth();
  const [sentTo, setSentTo] = useState('');
  const [error, setError] = useState('');
  const form = useZodForm(signupSchema, {
    defaultValues: {
      customerCategory: 'small_clinic',
      organizationName: '',
      contactPhone: '',
      addressLine1: '',
      city: '',
      state: '',
      postalCode: '',
      ownerName: '',
      ownerEmail: '',
    },
  });
  const e = form.formState.errors;
  return (
    <AuthLayout title="Start your free trial" subtitle="30 days, all core features, no card needed.">
      {sentTo ? (
        <Alert tone="success">
          Check {sentTo} for an email with a link to set your password. The link is valid for 7 days.
        </Alert>
      ) : (
        <form
          className="space-y-4"
          noValidate
          onSubmit={form.handleSubmit(async (v) => {
            setError('');
            try {
              await api.post('/api/v1/signup', v);
              setSentTo(v.ownerEmail);
            } catch (err) {
              setError(applyServerErrors(err, form as never));
            }
          })}
        >
          {error && <Alert>{error}</Alert>}
          <Field label="I am a" error={e.customerCategory?.message}>
            {(p) => (
              <Select {...p} {...form.register('customerCategory')}>
                {CATEGORIES.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Clinic or hospital name" error={e.organizationName?.message}>
            {(p) => <Input {...p} {...form.register('organizationName')} autoComplete="organization" />}
          </Field>
          <Field label="Your name" error={e.ownerName?.message}>
            {(p) => <Input {...p} {...form.register('ownerName')} autoComplete="name" />}
          </Field>
          <Field label="Your email" error={e.ownerEmail?.message}>
            {(p) => <Input {...p} {...form.register('ownerEmail')} type="email" autoComplete="email" />}
          </Field>
          <Field label="Phone" hint="+91…" error={e.contactPhone?.message}>
            {(p) => <Input {...p} {...form.register('contactPhone')} type="tel" autoComplete="tel" />}
          </Field>
          <Field label="Address" error={e.addressLine1?.message}>
            {(p) => <Input {...p} {...form.register('addressLine1')} autoComplete="address-line1" />}
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="City" error={e.city?.message}>
              {(p) => <Input {...p} {...form.register('city')} autoComplete="address-level2" />}
            </Field>
            <Field label="State" error={e.state?.message}>
              {(p) => <Input {...p} {...form.register('state')} autoComplete="address-level1" />}
            </Field>
            <Field label="PIN code" error={e.postalCode?.message}>
              {(p) => (
                <Input
                  {...p}
                  {...form.register('postalCode')}
                  inputMode="numeric"
                  autoComplete="postal-code"
                />
              )}
            </Field>
          </div>
          <Button type="submit" className="w-full" busy={form.formState.isSubmitting}>
            Start free trial
          </Button>
        </form>
      )}
      <p className="mt-4 text-center text-sm">
        <Link to="/login" className="text-teal-700 hover:underline">
          Already have an account? Sign in
        </Link>
      </p>
    </AuthLayout>
  );
}
