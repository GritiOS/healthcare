import type { Problem } from '@hms/contracts';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly problem: Problem & Record<string, unknown>,
  ) {
    super(problem.detail ?? problem.title);
  }

  /** Field errors keyed by field path, for form display. */
  fieldErrors(): Record<string, string> {
    return Object.fromEntries((this.problem.errors ?? []).map((e) => [e.field, e.message]));
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null>;
  /** Resource version for optimistic locking (sent as If-Match). */
  version?: number;
  idempotencyKey?: string;
}

/**
 * Fetch wrapper for the platform API. The access token lives only in memory; the refresh token is an HttpOnly
 * cookie the browser sends to /api/v1/auth. A 401 triggers one silent refresh and a retry.
 */
export class ApiClient {
  private accessToken: string | null = null;
  private refreshing: Promise<boolean> | null = null;
  onSessionEnded?: () => void;

  constructor(readonly baseUrl: string) {}

  setToken(token: string | null): void {
    this.accessToken = token;
  }

  hasToken(): boolean {
    return this.accessToken !== null;
  }

  private async send(path: string, opts: RequestOptions, retry: boolean, accept: string): Promise<Response> {
    const url = new URL(path, this.baseUrl);
    for (const [k, v] of Object.entries(opts.query ?? {}))
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { Accept: accept };
    const form = typeof FormData !== 'undefined' && opts.body instanceof FormData;
    if (opts.body !== undefined && !form) headers['Content-Type'] = 'application/json';
    if (this.accessToken) headers.Authorization = `Bearer ${this.accessToken}`;
    if (opts.version !== undefined) headers['If-Match'] = `"${opts.version}"`;
    if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
    const res = await fetch(url, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body === undefined ? undefined : form ? (opts.body as FormData) : JSON.stringify(opts.body),
      credentials: 'include',
    });
    if (res.status === 401 && retry && this.accessToken && !path.startsWith('/api/v1/auth/refresh')) {
      if (await this.refresh()) return this.send(path, opts, false, accept);
      this.onSessionEnded?.();
    }
    if (!res.ok) {
      const text = await res.text();
      const problem = (text ? (JSON.parse(text) as Problem & Record<string, unknown>) : undefined) ?? {
        type: '/problems/internal-error',
        title: 'Request failed',
        status: res.status,
      };
      throw new ApiError(res.status, problem);
    }
    return res;
  }

  async request<T>(path: string, opts: RequestOptions = {}, retry = true): Promise<T> {
    const res = await this.send(path, opts, retry, 'application/json');
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    return (text ? (JSON.parse(text) as unknown) : undefined) as T;
  }

  /** Multipart upload (a FormData body; the browser sets the boundary). */
  upload = <T>(path: string, form: FormData) => this.request<T>(path, { method: 'POST', body: form });

  /** Binary download as a Blob (for example a document to show or save). */
  async blob(path: string): Promise<Blob> {
    return (await this.send(path, {}, true, '*/*')).blob();
  }

  /** A file made from a POSTed selection (for example a bank payment file). */
  async blobPost(path: string, body: unknown): Promise<Blob> {
    return (await this.send(path, { method: 'POST', body }, true, '*/*')).blob();
  }

  get = <T>(path: string, query?: RequestOptions['query']) => this.request<T>(path, { query });
  post = <T>(path: string, body?: unknown, opts: Omit<RequestOptions, 'method' | 'body'> = {}) =>
    this.request<T>(path, { ...opts, method: 'POST', body: body ?? {} });
  patch = <T>(path: string, body: unknown, version: number) =>
    this.request<T>(path, { method: 'PATCH', body, version });
  put = <T>(path: string, body: unknown, version?: number) =>
    this.request<T>(path, { method: 'PUT', body, version });
  del = <T>(path: string, opts: Omit<RequestOptions, 'method'> = {}) =>
    this.request<T>(path, { ...opts, method: 'DELETE' });

  /** Rotates the refresh cookie; concurrent callers share one refresh. */
  refresh(): Promise<boolean> {
    this.refreshing ??= (async () => {
      try {
        const res = await fetch(new URL('/api/v1/auth/refresh', this.baseUrl), {
          method: 'POST',
          credentials: 'include',
          headers: { 'X-HMS-CSRF': '1' },
        });
        if (!res.ok) {
          this.accessToken = null;
          return false;
        }
        this.accessToken = ((await res.json()) as { accessToken: string }).accessToken;
        return true;
      } catch {
        return false;
      } finally {
        setTimeout(() => (this.refreshing = null), 0);
      }
    })();
    return this.refreshing;
  }

  async logout(): Promise<void> {
    await fetch(new URL('/api/v1/auth/logout', this.baseUrl), {
      method: 'POST',
      credentials: 'include',
      headers: { 'X-HMS-CSRF': '1' },
    }).catch(() => undefined);
    this.accessToken = null;
  }
}

export const apiBaseUrl = (): string => import.meta.env.VITE_API_URL ?? window.location.origin;
