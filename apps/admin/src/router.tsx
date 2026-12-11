import {
  AccountPage,
  AppShell,
  ForgotPasswordPage,
  Loading,
  LoginFlow,
  NavItem,
  ResetPasswordPage,
  useAccess,
  useAuth,
  WorkplacePicker,
} from '@hms/ui';
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Navigate,
  Outlet,
  useNavigate,
  useParams,
  useRouterState,
  useSearch,
} from '@tanstack/react-router';
import { z } from 'zod';
import { AddonsPage } from './pages/addons';
import { PlatformAuditPage } from './pages/audit';
import { BillingSettingsPage } from './pages/billing-settings';
import { InvoicesPage } from './pages/invoices';
import { PlanDetailPage, PlansPage } from './pages/plans';
import { MySupportAccessPage } from './pages/support';
import { TenantDetailPage, TenantsPage } from './pages/tenants';
import { TerminologyPage } from './pages/terminology';
import { PlatformUsersPage } from './pages/users';

const PUBLIC = ['/login', '/forgot-password', '/reset-password', '/set-password'];

function Root() {
  const { status, me } = useAuth();
  const navigate = useNavigate();
  const path = useRouterState({ select: (s) => s.location.pathname });
  if (PUBLIC.includes(path)) return <Outlet />;
  if (status === 'loading') return <Loading />;
  if (status === 'anonymous') return <Navigate to="/login" />;
  if (me?.workplace?.kind !== 'platform')
    return <WorkplacePicker kinds={['platform']} onSelected={() => void navigate({ to: '/' })} />;
  return <Shell />;
}

function Shell() {
  const access = useAccess();
  const nav: NavItem[] = [
    { label: 'Tenants', to: '/', visible: access.has('platform.tenant:view') },
    { label: 'Invoices', to: '/invoices', visible: access.has('platform.subscription:view') },
    { label: 'Plans', to: '/plans', visible: access.has('platform.plan:view') },
    { label: 'Add-ons', to: '/addons', visible: access.has('platform.plan:view') },
    { label: 'Billing settings', to: '/billing-settings', visible: access.has('platform.subscription:view') },
    { label: 'Terminology', to: '/terminology', visible: access.has('platform.terminology:edit') },
    { label: 'Platform staff', to: '/users', visible: access.has('platform.user:view') },
    { label: 'My support access', to: '/support-access', visible: access.has('platform.support:request') },
    { label: 'Audit log', to: '/audit', visible: access.has('platform.audit:view') },
    { label: 'My account', to: '/account', visible: true },
  ];
  return (
    <AppShell
      product="Platform administration"
      nav={nav}
      renderLink={(n) => (
        <Link
          to={n.to}
          activeOptions={{ exact: n.to === '/' }}
          className="block rounded-md px-3 py-2 text-sm text-slate-700 hover:bg-slate-100"
          activeProps={{ className: 'bg-teal-50 font-medium text-teal-800', 'aria-current': 'page' }}
        >
          {n.label}
        </Link>
      )}
    >
      <Outlet />
    </AppShell>
  );
}

const rootRoute = createRootRoute({ component: Root });
const tokenSearch = z.object({ token: z.string().catch('') });

function PasswordRoute({ title }: { title?: string }) {
  const { token } = useSearch({ strict: false }) as { token: string };
  const navigate = useNavigate();
  return <ResetPasswordPage token={token} title={title} onDone={() => void navigate({ to: '/login' })} />;
}

const routes = [
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/login',
    component: function Login() {
      const navigate = useNavigate();
      return (
        <LoginFlow
          onAuthenticated={() => void navigate({ to: '/' })}
          links={
            <Link to="/forgot-password" className="text-teal-700 hover:underline">
              Forgot your password?
            </Link>
          }
        />
      );
    },
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/forgot-password',
    component: () => (
      <ForgotPasswordPage
        backLink={
          <Link to="/login" className="text-teal-700 hover:underline">
            Back to sign in
          </Link>
        }
      />
    ),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/reset-password',
    validateSearch: tokenSearch,
    component: () => <PasswordRoute />,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/set-password',
    validateSearch: tokenSearch,
    component: () => <PasswordRoute title="Set your password" />,
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/', component: TenantsPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/tenants/$id',
    component: function Detail() {
      const { id } = useParams({ strict: false }) as { id: string };
      return <TenantDetailPage id={id} />;
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/invoices', component: InvoicesPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/terminology', component: TerminologyPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/plans', component: PlansPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/plans/$id',
    component: function Detail() {
      const { id } = useParams({ strict: false }) as { id: string };
      return <PlanDetailPage id={id} />;
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/addons', component: AddonsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/billing-settings', component: BillingSettingsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/users', component: PlatformUsersPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/support-access', component: MySupportAccessPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/audit', component: PlatformAuditPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/account', component: AccountPage }),
] as const;

export const router = createRouter({ routeTree: rootRoute.addChildren([...routes]) });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
