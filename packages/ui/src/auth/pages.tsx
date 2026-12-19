import {
  acceptInvitationSchema,
  AuthStep,
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  passwordSchema,
  totpCodeSchema,
  Workplace,
} from '@hms/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ReactNode, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { ApiError } from '../api';
import { applyServerErrors, errorMessage, useZodForm } from '../components/form';
import {
  Alert,
  Badge,
  Button,
  Card,
  DescriptionList,
  Field,
  Input,
  Loading,
  PageHeader,
  Table,
} from '../components/ui';
import { useAuth } from './auth-context';

export function AuthLayout({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-12">
      <div className="w-full max-w-md">
        <div className="mb-6 text-center">
          <p className="text-sm font-semibold uppercase tracking-wide text-teal-700">Hospital Platform</p>
          <h1 className="mt-2 text-2xl font-semibold text-slate-900">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-slate-600">{subtitle}</p>}
        </div>
        <div className="rounded-lg bg-white p-6 shadow-sm ring-1 ring-slate-200">{children}</div>
      </div>
    </main>
  );
}

const codeForm = z.object({ code: totpCodeSchema });

/** Email + password, then MFA verification or enrolment when required (AR-06). */
/** R16-20: sends the browser to the organization's identity provider, found from the email's domain. */
function SsoStart({ onBack }: { onBack: () => void }) {
  const { api } = useAuth();
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<{ id: string; name: string }[]>([]);
  const start = async (tenantId?: string) => {
    setError('');
    setBusy(true);
    try {
      const r = await api.post<{ redirectUrl: string | null; organizations: { id: string; name: string }[] }>(
        '/api/v1/auth/sso/start',
        { email, ...(tenantId ? { tenantId } : {}) },
      );
      if (r.redirectUrl) window.location.assign(r.redirectUrl);
      else setChoices(r.organizations);
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 404
          ? 'Single sign-on is not set up for this email. Sign in with your password.'
          : errorMessage(err),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthLayout title="Sign in with single sign-on">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        {error && <Alert>{error}</Alert>}
        <Field label="Work email" hint="You will continue at your organization's sign-in page.">
          {(p) => (
            <Input
              {...p}
              type="email"
              autoComplete="username"
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          )}
        </Field>
        {choices.length > 1 && (
          <div className="space-y-2">
            <p className="text-sm text-slate-600">Choose your organization:</p>
            {choices.map((c) => (
              <Button
                key={c.id}
                type="button"
                variant="secondary"
                className="w-full"
                onClick={() => void start(c.id)}
              >
                {c.name}
              </Button>
            ))}
          </div>
        )}
        <Button type="submit" className="w-full" busy={busy} disabled={!email}>
          Continue
        </Button>
        <Button type="button" variant="ghost" className="w-full" onClick={onBack}>
          Sign in with a password instead
        </Button>
      </form>
    </AuthLayout>
  );
}

const handledStates = new Set<string>();

/** R16-20: the identity provider returns here with a code; the server checks it and signs the member in. */
export function SsoCallbackPage({ onAuthenticated }: { onAuthenticated: () => void }) {
  const { api, applyStep } = useAuth();
  const [error, setError] = useState('');
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const code = q.get('code');
    const state = q.get('state');
    if (q.get('error')) {
      setError(q.get('error_description') || 'Your organization did not complete the sign-in.');
      return;
    }
    if (!code || !state) {
      setError('This sign-in link is incomplete. Start again.');
      return;
    }
    // A code works once, so the page posts it once even when React runs effects twice.
    if (handledStates.has(state)) return;
    handledStates.add(state);
    void api
      .post<AuthStep>('/api/v1/auth/sso/callback', { code, state })
      .then(applyStep)
      .then((s) => (s.status === 'authenticated' ? onAuthenticated() : setError('Sign-in did not complete.')))
      .catch((err) => setError(errorMessage(err)));
  }, [api, applyStep, onAuthenticated]);
  return (
    <AuthLayout title="Signing you in">
      {error ? (
        <div className="space-y-4">
          <Alert>{error}</Alert>
          <a href="/login" className="block text-center text-sm text-teal-700 hover:underline">
            Back to sign-in
          </a>
        </div>
      ) : (
        <Loading />
      )}
    </AuthLayout>
  );
}

export function LoginFlow({
  onAuthenticated,
  links,
  sso = false,
}: {
  onAuthenticated: () => void;
  links?: ReactNode;
  /** Offer single sign-on (staff app). */
  sso?: boolean;
}) {
  const { api, applyStep } = useAuth();
  const [step, setStep] = useState<AuthStep | null>(null);
  const [error, setError] = useState<string>('');
  const [ssoMode, setSsoMode] = useState(false);
  const login = useZodForm(loginSchema, { defaultValues: { email: '', password: '' } });
  const code = useZodForm(codeForm, { defaultValues: { code: '' } });

  const handle = async (next: AuthStep) => {
    const applied = await applyStep(next);
    if (applied.status === 'authenticated') onAuthenticated();
    else setStep(applied);
  };

  if (step?.status === 'mfa_required' || step?.status === 'mfa_enrollment_required') {
    const enrolling = step.status === 'mfa_enrollment_required';
    return (
      <AuthLayout title={enrolling ? 'Set up your authenticator app' : 'Enter your authenticator code'}>
        <form
          className="space-y-4"
          onSubmit={code.handleSubmit(async (v) => {
            setError('');
            try {
              const next = enrolling
                ? await api.post<AuthStep>('/api/v1/auth/mfa/enroll', {
                    enrollmentToken: step.enrollmentToken,
                    code: v.code,
                  })
                : await api.post<AuthStep>('/api/v1/auth/mfa/verify', {
                    mfaToken: step.mfaToken,
                    code: v.code,
                  });
              await handle(next);
            } catch (err) {
              setError(applyServerErrors(err, code as never) || errorMessage(err));
            }
          })}
        >
          {enrolling && (
            <Alert tone="info">
              Your organization requires an authenticator app. Add this key to your app (for example Google
              Authenticator or Microsoft Authenticator), then enter the 6-digit code.
              <code className="mt-2 block break-all rounded bg-white px-2 py-1 font-mono text-slate-900">
                {step.secret}
              </code>
            </Alert>
          )}
          {error && <Alert>{error}</Alert>}
          <Field label="6-digit code" error={code.formState.errors.code?.message}>
            {(p) => (
              <Input
                {...p}
                {...code.register('code')}
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                maxLength={6}
              />
            )}
          </Field>
          <Button type="submit" className="w-full" busy={code.formState.isSubmitting}>
            {enrolling ? 'Confirm and sign in' : 'Verify'}
          </Button>
        </form>
      </AuthLayout>
    );
  }

  if (ssoMode) return <SsoStart onBack={() => setSsoMode(false)} />;

  return (
    <AuthLayout title="Sign in">
      <form
        className="space-y-4"
        onSubmit={login.handleSubmit(async (v) => {
          setError('');
          try {
            await handle(await api.post<AuthStep>('/api/v1/auth/login', v));
          } catch (err) {
            setError(err instanceof ApiError ? errorMessage(err) : 'Cannot reach the server.');
          }
        })}
      >
        {error && <Alert>{error}</Alert>}
        <Field label="Email" error={login.formState.errors.email?.message}>
          {(p) => (
            <Input {...p} {...login.register('email')} type="email" autoComplete="username" autoFocus />
          )}
        </Field>
        <Field label="Password" error={login.formState.errors.password?.message}>
          {(p) => (
            <Input {...p} {...login.register('password')} type="password" autoComplete="current-password" />
          )}
        </Field>
        <Button type="submit" className="w-full" busy={login.formState.isSubmitting}>
          Sign in
        </Button>
        {sso && (
          <Button type="button" variant="secondary" className="w-full" onClick={() => setSsoMode(true)}>
            Sign in with single sign-on
          </Button>
        )}
        {links && <div className="text-center text-sm">{links}</div>}
      </form>
    </AuthLayout>
  );
}

export function ForgotPasswordPage({ backLink }: { backLink: ReactNode }) {
  const { api } = useAuth();
  const [sent, setSent] = useState(false);
  const form = useZodForm(forgotPasswordSchema, { defaultValues: { email: '' } });
  return (
    <AuthLayout title="Reset your password">
      {sent ? (
        <Alert tone="success">
          If an account exists for that email, a reset link is on its way. It is valid for 30 minutes.
        </Alert>
      ) : (
        <form
          className="space-y-4"
          onSubmit={form.handleSubmit(async (v) => {
            await api.post('/api/v1/auth/password/forgot', v).catch(() => undefined);
            setSent(true);
          })}
        >
          <Field label="Email" error={form.formState.errors.email?.message}>
            {(p) => (
              <Input {...p} {...form.register('email')} type="email" autoComplete="username" autoFocus />
            )}
          </Field>
          <Button type="submit" className="w-full" busy={form.formState.isSubmitting}>
            Email me a link
          </Button>
        </form>
      )}
      <p className="mt-4 text-center text-sm">{backLink}</p>
    </AuthLayout>
  );
}

const newPasswordForm = z
  .object({ password: passwordSchema, confirm: z.string() })
  .refine((v) => v.password === v.confirm, { path: ['confirm'], message: 'Passwords do not match.' });

export function ResetPasswordPage({
  token,
  title = 'Choose a new password',
  onDone,
}: {
  token: string;
  title?: string;
  onDone: () => void;
}) {
  const { api } = useAuth();
  const [error, setError] = useState('');
  const form = useZodForm(newPasswordForm, { defaultValues: { password: '', confirm: '' } });
  return (
    <AuthLayout title={title} subtitle="Use at least 12 characters. A memorable phrase works well.">
      <form
        className="space-y-4"
        onSubmit={form.handleSubmit(async (v) => {
          setError('');
          try {
            await api.post('/api/v1/auth/password/reset', { token, password: v.password });
            onDone();
          } catch (err) {
            setError(applyServerErrors(err, form as never) || errorMessage(err));
          }
        })}
      >
        {error && <Alert>{error}</Alert>}
        <Field label="New password" error={form.formState.errors.password?.message}>
          {(p) => (
            <Input
              {...p}
              {...form.register('password')}
              type="password"
              autoComplete="new-password"
              autoFocus
            />
          )}
        </Field>
        <Field label="Repeat new password" error={form.formState.errors.confirm?.message}>
          {(p) => <Input {...p} {...form.register('confirm')} type="password" autoComplete="new-password" />}
        </Field>
        <Button type="submit" className="w-full" busy={form.formState.isSubmitting}>
          Save password
        </Button>
      </form>
    </AuthLayout>
  );
}

interface InvitationInfo {
  organizationName: string;
  email: string;
  existingAccount: boolean;
  expiresAt: string;
}

export function AcceptInvitationPage({ token, onDone }: { token: string; onDone: () => void }) {
  const { api } = useAuth();
  const [error, setError] = useState('');
  const info = useQuery({
    queryKey: ['invitation', token],
    queryFn: () => api.post<InvitationInfo>('/api/v1/auth/invitations/inspect', { token }),
    retry: false,
  });
  const form = useZodForm(acceptInvitationSchema, {
    defaultValues: { token, password: '', name: undefined },
  });
  if (info.isLoading)
    return (
      <AuthLayout title="Invitation">
        <Loading />
      </AuthLayout>
    );
  if (info.isError)
    return (
      <AuthLayout title="Invitation">
        <Alert>{errorMessage(info.error)}</Alert>
      </AuthLayout>
    );
  const i = info.data!;
  return (
    <AuthLayout title={`Join ${i.organizationName}`} subtitle={i.email}>
      <form
        className="space-y-4"
        onSubmit={form.handleSubmit(async (v) => {
          setError('');
          try {
            await api.post('/api/v1/auth/invitations/accept', v);
            onDone();
          } catch (err) {
            setError(applyServerErrors(err, form as never) || errorMessage(err));
          }
        })}
      >
        {error && <Alert>{error}</Alert>}
        {i.existingAccount ? (
          <Alert tone="info">
            You already have an account. Confirm with your current password to add this organization.
          </Alert>
        ) : (
          <Field label="Your name (optional)" error={form.formState.errors.name?.message}>
            {(p) => (
              <Input
                {...p}
                {...form.register('name', { setValueAs: (v: string) => v || undefined })}
                autoComplete="name"
              />
            )}
          </Field>
        )}
        <Field
          label={i.existingAccount ? 'Current password' : 'Choose a password'}
          hint={i.existingAccount ? undefined : 'At least 12 characters.'}
          error={form.formState.errors.password?.message}
        >
          {(p) => (
            <Input
              {...p}
              {...form.register('password')}
              type="password"
              autoComplete={i.existingAccount ? 'current-password' : 'new-password'}
            />
          )}
        </Field>
        <Button type="submit" className="w-full" busy={form.formState.isSubmitting}>
          Accept invitation
        </Button>
      </form>
    </AuthLayout>
  );
}

export function WorkplacePicker({
  kinds,
  onSelected,
}: {
  kinds: Workplace['kind'][];
  onSelected: () => void;
}) {
  const { workplaces, selectWorkplace, logout, me } = useAuth();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const list = workplaces.filter((w) => kinds.includes(w.kind));
  const auto = useRef(false);
  // With exactly one workplace there is nothing to choose: enter it directly.
  useEffect(() => {
    if (list.length !== 1 || auto.current) return;
    auto.current = true;
    void selectWorkplace(list[0]!).then(onSelected, (err: unknown) => setError(errorMessage(err)));
  }, [list, selectWorkplace, onSelected]);
  if (list.length === 1 && !error)
    return (
      <AuthLayout title="Opening your workplace…">
        <Loading />
      </AuthLayout>
    );
  return (
    <AuthLayout title="Choose a workplace" subtitle={me?.user.email}>
      {error && <Alert>{error}</Alert>}
      {list.length === 0 ? (
        <Alert tone="warning">
          Your account has no active workplace here. Ask an administrator for an invitation.
        </Alert>
      ) : (
        <ul className="space-y-2">
          {list.map((w) => {
            const key = `${w.kind}:${w.tenantId ?? 'platform'}`;
            return (
              <li key={key}>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={async () => {
                    setBusy(key);
                    setError('');
                    try {
                      await selectWorkplace(w);
                      onSelected();
                    } catch (err) {
                      setError(errorMessage(err));
                    } finally {
                      setBusy(null);
                    }
                  }}
                  className="flex w-full items-center justify-between rounded-md px-4 py-3 text-left ring-1 ring-slate-200 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-teal-700"
                >
                  <span>
                    <span className="block font-medium text-slate-900">{w.name}</span>
                    <span className="block text-sm text-slate-600">{w.roles.join(', ') || 'Member'}</span>
                  </span>
                  {w.kind === 'support' && <Badge tone="warning">Read-only</Badge>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <Button variant="ghost" className="mt-4 w-full" onClick={() => void logout()}>
        Sign out
      </Button>
    </AuthLayout>
  );
}

interface SessionItem {
  id: string;
  current: boolean;
  lastSeenAt: string;
  ip: string | null;
  userAgent: string | null;
}

/** Own profile, password, authenticator app, sessions and sign-in activity. */
export function AccountPage() {
  const { api, me, reload } = useAuth();
  const qc = useQueryClient();
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [totp, setTotp] = useState<{ secret: string } | null>(null);
  const sessions = useQuery({
    queryKey: ['sessions'],
    queryFn: () => api.get<{ data: SessionItem[] }>('/api/v1/auth/sessions'),
  });
  const events = useQuery({
    queryKey: ['login-events'],
    queryFn: () =>
      api.get<{ data: { event: string; outcome: string; ip: string | null; occurredAt: string }[] }>(
        '/api/v1/auth/login-events',
      ),
  });
  const pw = useZodForm(changePasswordSchema, { defaultValues: { currentPassword: '', newPassword: '' } });
  const code = useZodForm(codeForm, { defaultValues: { code: '' } });
  if (!me) return <Loading />;
  return (
    <div className="space-y-6">
      <PageHeader title="My account" />
      {message && <Alert tone={message.tone}>{message.text}</Alert>}
      <Card title="Profile">
        <DescriptionList
          items={[
            ['Name', me.user.name],
            ['Email', me.user.email],
            ['Phone', me.user.phone],
          ]}
        />
      </Card>
      <Card title="Change password">
        <form
          className="grid max-w-md gap-4"
          onSubmit={pw.handleSubmit(async (v) => {
            try {
              await api.post('/api/v1/auth/password/change', v);
              pw.reset();
              setMessage({ tone: 'success', text: 'Password changed. Other sessions were signed out.' });
              void qc.invalidateQueries({ queryKey: ['sessions'] });
            } catch (err) {
              setMessage({
                tone: 'error',
                text: applyServerErrors(err, pw as never) || 'Check the highlighted fields.',
              });
            }
          })}
        >
          <Field label="Current password" error={pw.formState.errors.currentPassword?.message}>
            {(p) => (
              <Input
                {...p}
                {...pw.register('currentPassword')}
                type="password"
                autoComplete="current-password"
              />
            )}
          </Field>
          <Field
            label="New password"
            hint="At least 12 characters."
            error={pw.formState.errors.newPassword?.message}
          >
            {(p) => (
              <Input {...p} {...pw.register('newPassword')} type="password" autoComplete="new-password" />
            )}
          </Field>
          <div>
            <Button type="submit" busy={pw.formState.isSubmitting}>
              Change password
            </Button>
          </div>
        </form>
      </Card>
      <Card title="Authenticator app">
        {me.user.mfaEnabled ? (
          <p className="text-sm text-slate-700">
            <Badge tone="success">On</Badge> Sign-in asks for a code from your authenticator app.
          </p>
        ) : totp ? (
          <form
            className="grid max-w-md gap-4"
            onSubmit={code.handleSubmit(async (v) => {
              try {
                await api.post('/api/v1/auth/mfa/totp/confirm', v);
                setTotp(null);
                await reload();
                setMessage({ tone: 'success', text: 'Authenticator app set up.' });
              } catch (err) {
                setMessage({
                  tone: 'error',
                  text: applyServerErrors(err, code as never) || errorMessage(err),
                });
              }
            })}
          >
            <Alert tone="info">
              Add this key to your authenticator app, then enter the code it shows.
              <code className="mt-2 block break-all font-mono">{totp.secret}</code>
            </Alert>
            <Field label="6-digit code" error={code.formState.errors.code?.message}>
              {(p) => <Input {...p} {...code.register('code')} inputMode="numeric" maxLength={6} />}
            </Field>
            <div>
              <Button type="submit">Confirm</Button>
            </div>
          </form>
        ) : (
          <Button
            variant="secondary"
            onClick={async () => setTotp(await api.post<{ secret: string }>('/api/v1/auth/mfa/totp/setup'))}
          >
            Set up authenticator app
          </Button>
        )}
      </Card>
      <Card title="Active sessions">
        <Table
          rows={sessions.data?.data ?? []}
          rowKey={(s) => s.id}
          columns={[
            {
              header: 'Device',
              cell: (s) => <span className="line-clamp-1">{s.userAgent ?? 'Unknown'}</span>,
            },
            { header: 'IP', cell: (s) => s.ip ?? '—' },
            { header: 'Last active', cell: (s) => new Date(s.lastSeenAt).toLocaleString() },
            {
              header: '',
              cell: (s) =>
                s.current ? (
                  <Badge tone="info">This device</Badge>
                ) : (
                  <Button
                    variant="ghost"
                    onClick={async () => {
                      await api.del(`/api/v1/auth/sessions/${s.id}`);
                      void qc.invalidateQueries({ queryKey: ['sessions'] });
                    }}
                  >
                    Sign out
                  </Button>
                ),
            },
          ]}
        />
      </Card>
      <Card title="Recent sign-in activity">
        <Table
          rows={events.data?.data ?? []}
          rowKey={(e) => `${e.occurredAt}${e.event}`}
          columns={[
            { header: 'When', cell: (e) => new Date(e.occurredAt).toLocaleString() },
            { header: 'Event', cell: (e) => e.event },
            {
              header: 'Result',
              cell: (e) => <Badge tone={e.outcome === 'success' ? 'success' : 'danger'}>{e.outcome}</Badge>,
            },
            { header: 'IP', cell: (e) => e.ip ?? '—' },
          ]}
        />
      </Card>
    </div>
  );
}
