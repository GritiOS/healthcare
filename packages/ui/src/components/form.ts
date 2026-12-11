import { zodResolver } from '@hookform/resolvers/zod';
import { FieldValues, Path, useForm, UseFormProps, UseFormReturn } from 'react-hook-form';
import type { z } from 'zod';
import { ApiError } from '../api';

/** React Hook Form with the shared Zod contract as resolver (DEVELOPMENT_STANDARDS.md §5). */
/** Empty text inputs mean "not provided" (create forms) or "clear the value" (edit forms, emptyAs: 'null'). */
function normalizeEmpty(value: unknown, emptyAs: undefined | null): unknown {
  if (value === '') return emptyAs;
  if (Array.isArray(value)) return value.map((v) => normalizeEmpty(v, emptyAs));
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalizeEmpty(v, emptyAs)]));
  }
  return value;
}

export function useZodForm<S extends z.ZodType<FieldValues, FieldValues>>(
  schema: S,
  props: Omit<UseFormProps<z.input<S>, unknown, z.output<S>>, 'resolver'> & {
    emptyAs?: 'undefined' | 'null';
  } = {},
): UseFormReturn<z.input<S>, unknown, z.output<S>> {
  const { emptyAs, ...rest } = props;
  const resolve = zodResolver(schema as never) as unknown as (
    v: unknown,
    c: unknown,
    o: unknown,
  ) => Promise<never>;
  const empty = emptyAs === 'null' ? null : undefined;
  return useForm<z.input<S>, unknown, z.output<S>>({
    ...rest,
    resolver: ((values: unknown, ctx: unknown, options: unknown) =>
      resolve(normalizeEmpty(values, empty), ctx, options)) as never,
  });
}

/** Shows API field errors on the form; returns the general message for errors not tied to a field. */
export function applyServerErrors<T extends FieldValues>(
  err: unknown,
  form: UseFormReturn<T, unknown, FieldValues>,
): string {
  if (!(err instanceof ApiError)) return 'Something went wrong. Please try again.';
  const errors = err.problem.errors ?? [];
  for (const e of errors) form.setError(e.field as Path<T>, { message: e.message });
  return errors.length ? (err.problem.detail ?? '') : (err.problem.detail ?? err.problem.title);
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.problem.detail ?? err.problem.title;
  return 'Something went wrong. Please try again.';
}
