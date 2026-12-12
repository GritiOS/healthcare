import { MANAGE_TOKEN_HEADER } from '@hms/contracts';

/** Minimal client for the public booking API: no login, no cookies, tokens only in the body or a header. */
export class BookingError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly fields: Record<string, string> = {},
  ) {
    super(message);
  }
}

const base = () => import.meta.env.VITE_API_URL ?? window.location.origin;

async function call<T>(
  path: string,
  init: {
    method?: 'GET' | 'POST';
    body?: unknown;
    query?: Record<string, string>;
    manageToken?: string;
  } = {},
): Promise<T> {
  const url = new URL(`/api/v1/public/booking${path}`, base());
  for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (init.manageToken) headers[MANAGE_TOKEN_HEADER] = init.manageToken;
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    throw new BookingError(0, 'We could not reach the clinic. Check your internet connection and try again.');
  }
  if (res.status === 204) return undefined as T;
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const errors = (body.errors as { field: string; message: string }[] | undefined) ?? [];
    const message =
      res.status === 404
        ? 'Online booking is not available here. Please call the clinic.'
        : res.status === 429
          ? 'Too many attempts. Please wait a while and try again.'
          : ((body.detail as string | undefined) ??
            errors[0]?.message ??
            'Something went wrong. Please try again.');
    throw new BookingError(
      res.status,
      message,
      body.code as string | undefined,
      Object.fromEntries(errors.map((e) => [e.field, e.message])),
    );
  }
  return body as T;
}

export const bookingApi = {
  info: (slug: string) => call<import('@hms/contracts').PublicBookingInfo>(`/${encodeURIComponent(slug)}`),
  slots: (slug: string, q: { branchId: string; doctorId: string; date: string }) =>
    call<{ timeZone: string; slots: { startsAt: string; available: boolean }[] }>(
      `/${encodeURIComponent(slug)}/slots`,
      { query: q },
    ),
  requestCode: (slug: string, email: string) =>
    call<void>(`/${encodeURIComponent(slug)}/email-code`, { method: 'POST', body: { email } }),
  verifyCode: (slug: string, email: string, code: string) =>
    call<{ bookingToken: string; expiresIn: number }>(`/${encodeURIComponent(slug)}/email-code/verify`, {
      method: 'POST',
      body: { email, code },
    }),
  book: (slug: string, body: unknown) =>
    call<import('@hms/contracts').PublicAppointment & { manageToken: string }>(
      `/${encodeURIComponent(slug)}/appointments`,
      { method: 'POST', body },
    ),
  view: (manageToken: string) => call<import('@hms/contracts').PublicAppointment>('/manage', { manageToken }),
  cancel: (manageToken: string, reason?: string) =>
    call<import('@hms/contracts').PublicAppointment>('/manage/cancel', {
      method: 'POST',
      body: reason ? { reason } : {},
      manageToken,
    }),
};

export const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong.');
