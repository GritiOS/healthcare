import {
  AcceptInvitationPage,
  Alert,
  AccountPage,
  AppShell,
  ForgotPasswordPage,
  Loading,
  LoginFlow,
  SsoCallbackPage,
  NavItem,
  ResetPasswordPage,
  useAccess,
  useAuth,
  WorkplacePicker,
} from '@hms/ui';
import { useQueryClient } from '@tanstack/react-query';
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
import { MasterResource } from '@hms/contracts';
import { useState } from 'react';
import { z } from 'zod';
import { AppointmentsPage } from './pages/appointments';
import { AuditPage } from './pages/audit';
import { DashboardPage } from './pages/dashboard';
import { LabPage, RadiologyPage } from './pages/diagnostics';
import { InvestigationsSetupPage } from './pages/investigations-setup';
import { AdmissionPage, AdmissionsPage, BedBoardPage, IpdReportsPage, WardSetupPage } from './pages/ipd';
import { EmergencyBoardPage, EmergencyCasePage, TriageSetupPage } from './pages/emergency';
import { ClaimPage, InsuranceDeskPage, PayersPage, PreauthPage } from './pages/insurance';
import { AmbulancePage, AssetPage, AssetsPage, HousekeepingPage } from './pages/facilities';
import { AttendancePage, EmployeePage, EmployeesPage, HrSetupPage, LeavePage, RostersPage } from './pages/hr';
import { MyHrPage } from './pages/my-hr';
import { AnalyticsPage, ReportLibraryPage, ScheduledReportsPage } from './pages/analytics';
import {
  ConfigurationCopyPage,
  DataExportPage,
  RecordAccessPage,
  RetentionPage,
  SensitiveRecordsPage,
  SsoSettingsPage,
} from './pages/enterprise';
import { IntegrationsPage } from './pages/integrations';
import { AbdmPage, LabInterfacePage } from './pages/interop';
import { AccountingPage, BankFilesPage, DevicesPage } from './pages/operations';
import { PayrollPage, PayrollRunPage } from './pages/payroll';
import { OtListPage, OtSetupPage, SurgeryPage } from './pages/ot';
import { IndentsPage, ItemsPage, TransfersPage } from './pages/stores';
import { MedicalRecordsPage, MyDeficienciesPage, RecordFilePage } from './pages/records';
import { StationPage, WardSupplyPage } from './pages/nursing';
import { BranchDetailPage, BranchesPage } from './pages/branches';
import { DepartmentsPage } from './pages/departments';
import { DoctorsPage } from './pages/doctors';
import { MasterDataPage, MasterListPage, MASTERS } from './pages/masters';
import { TemplateDetailPage, TemplatesPage } from './pages/templates';
import { HospitalDetailPage, HospitalsPage } from './pages/hospitals';
import { OrganizationPage } from './pages/organization';
import { PatientRecordPage } from './pages/patient-record';
import { PatientsPage, RegisterPatientPage } from './pages/patients';
import { PrivacyNoticePage } from './pages/privacy-notice';
import { BillPrintPage, BillsPage } from './pages/billing';
import { CashDeskPage, FinanceReportsPage, MySharePage, RevenueSharePage } from './pages/finance';
import { PharmacyPage } from './pages/pharmacy';
import { PharmacySetupPage, PurchasingPage, StockPage, StockReportsPage } from './pages/stock';
import { QueuePage } from './pages/queue';
import { QueueDisplayPage } from './pages/queue-display';
import { DoctorLeavePage, NotificationsPage, WaitlistPage } from './pages/schedule-pages';
import { RoleDetailPage, RolesPage } from './pages/roles';
import { SettingsPage } from './pages/settings';
import { subscriptionNotice, SubscriptionPage } from './pages/subscription';
import { SignupPage } from './pages/signup';
import { SupportAccessPage } from './pages/support';
import { UserDetailPage, UsersPage } from './pages/users';
import { VisitPage, VisitsPage, WorklistPage } from './pages/visits';

const PUBLIC = [
  '/login',
  '/signup',
  '/forgot-password',
  '/reset-password',
  '/accept-invitation',
  '/sso/callback',
];

/** Gate: public pages, sign-in, workplace choice, then the application shell. */
function Root() {
  const { status, me } = useAuth();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const [picking, setPicking] = useState(false);
  const qc = useQueryClient();
  const navigate = useNavigate();
  if (PUBLIC.includes(path)) return <Outlet />;
  const bare = path === '/queue-display' || path.endsWith('/print');
  if (status === 'loading') return <Loading />;
  if (status === 'anonymous') return <Navigate to="/login" />;
  if (!me?.workplace || me.workplace.kind === 'platform' || picking) {
    return (
      <WorkplacePicker
        kinds={['tenant', 'support']}
        onSelected={() => {
          setPicking(false);
          qc.clear();
          void navigate({ to: '/' });
        }}
      />
    );
  }
  // Display board and print pages render without the application menu.
  if (bare) return <Outlet />;
  return <Shell onSwitch={() => setPicking(true)} />;
}

function Shell({ onSwitch }: { onSwitch: () => void }) {
  const access = useAccess();
  const { me } = useAuth();
  const nav: NavItem[] = [
    { label: 'Overview', to: '/', visible: true },
    { label: 'Analytics', to: '/analytics', visible: access.has('analytics:view') },
    {
      label: 'Report library',
      to: '/reports',
      visible: [
        'analytics:view',
        'finance_report:view',
        'stock:view',
        'ipd:view',
        'insurance:view',
        'attendance:manage',
        'payroll:view',
        'mrd:view',
        'audit:view',
      ].some((p) => access.has(p)),
    },
    { label: 'Scheduled reports', to: '/scheduled-reports', visible: access.has('report_schedule:manage') },
    { label: 'Patients', to: '/patients', visible: access.has('patient:view') },
    { label: 'Appointments', to: '/appointments', visible: access.has('appointment:view') },
    { label: 'Queue', to: '/queue', visible: access.has('appointment:view') },
    { label: 'Visits', to: '/visits', visible: access.has('encounter:view') },
    { label: 'My patients', to: '/worklist', visible: access.has('consultation:conduct') },
    { label: 'Emergency', to: '/emergency', visible: access.has('emergency:view') },
    { label: 'Admissions', to: '/admissions', visible: access.has('ipd:view') },
    { label: 'Bed board', to: '/beds', visible: access.has('ipd:view') },
    {
      label: 'Laboratory',
      to: '/lab',
      visible: ['specimen:collect', 'lab:process', 'lab_result:verify'].some((p) => access.has(p)),
    },
    {
      label: 'Radiology',
      to: '/radiology',
      visible: ['radiology:schedule', 'radiology:perform', 'radiology_report:write'].some((p) =>
        access.has(p),
      ),
    },
    { label: 'Pharmacy', to: '/pharmacy', visible: access.has('pharmacy:dispense') },
    { label: 'Ward supply', to: '/ward-supply', visible: access.has('ward_supply:issue') },
    { label: 'Stock', to: '/stock', visible: access.has('stock:view') },
    {
      label: 'Purchasing',
      to: '/purchasing',
      visible: ['purchase:order', 'purchase:approve', 'stock:receive'].some((p) => access.has(p)),
    },
    { label: 'Indents', to: '/indents', visible: access.has('indent:create') || access.has('indent:issue') },
    { label: 'Store transfers', to: '/transfers', visible: access.has('stock:transfer') },
    { label: 'Stock reports', to: '/stock-reports', visible: access.has('stock:view') },
    { label: 'Bills', to: '/bills', visible: access.has('bill:view') },
    {
      label: 'Cash & deposits',
      to: '/cash-desk',
      visible: ['billing:close_day', 'deposit:receive', 'bill:discount', 'discount:approve'].some((p) =>
        access.has(p),
      ),
    },
    { label: 'Finance reports', to: '/finance-reports', visible: access.has('finance_report:view') },
    {
      label: 'Nursing station',
      to: '/station',
      visible: access.has('nursing:chart') || access.has('mar:record'),
    },
    { label: 'IPD reports', to: '/ipd-reports', visible: access.has('ipd:view') },
    { label: 'Medical records', to: '/medical-records', visible: access.has('mrd:view') },
    { label: 'Insurance desk', to: '/insurance', visible: access.has('insurance:view') },
    { label: 'Operation theatre', to: '/ot', visible: access.has('ot:view') },
    { label: 'Assets', to: '/assets', visible: access.has('asset:view') || access.has('asset:report') },
    { label: 'Housekeeping', to: '/housekeeping', visible: access.has('housekeeping:view') },
    { label: 'Ambulance', to: '/ambulance', visible: access.has('ambulance:view') },
    { label: 'Employees', to: '/employees', visible: access.has('employee:view') },
    { label: 'Rosters', to: '/rosters', visible: access.has('roster:manage') },
    { label: 'Attendance', to: '/attendance', visible: access.has('attendance:manage') },
    { label: 'Leave', to: '/leave', visible: access.has('leave:approve') || access.has('attendance:manage') },
    { label: 'Payroll', to: '/payroll', visible: access.has('payroll:view') },
    {
      label: 'My record deficiencies',
      to: '/my-deficiencies',
      visible: access.has('consultation:conduct') && access.has('clinical_document:write'),
    },
    { label: 'Revenue share', to: '/revenue-share', visible: access.has('revenue_share:manage') },
    { label: 'My revenue share', to: '/my-share', visible: access.has('revenue_share:view_own') },
    { label: 'My HR', to: '/my-hr', visible: access.has('hr:self') },
    { label: 'Waitlist', to: '/waitlist', visible: access.has('appointment:view') },
    { label: 'Doctor leave', to: '/doctor-leave', visible: access.has('appointment:view') },
    { label: 'Patient messages', to: '/notifications', visible: access.has('notification:view') },
    { label: 'Organization', to: '/organization', visible: access.has('organization:view') },
    { label: 'Hospitals', to: '/hospitals', visible: access.has('hospital:view') },
    { label: 'Branches', to: '/branches', visible: access.has('branch:view') },
    { label: 'Departments', to: '/departments', visible: access.has('department:view') },
    { label: 'Master data', to: '/masters', visible: access.has('master:view') },
    { label: 'Doctors', to: '/doctors', visible: access.has('master:view') },
    { label: 'Clinical templates', to: '/clinical-templates', visible: access.has('master:view') },
    { label: 'Investigations setup', to: '/investigations-setup', visible: access.has('master:view') },
    { label: 'Pharmacy setup', to: '/pharmacy-setup', visible: access.has('store:manage') },
    {
      label: 'General items',
      to: '/items',
      visible: access.has('master:edit') || access.has('store:manage'),
    },
    {
      label: 'Ward set-up',
      to: '/ward-setup',
      visible: access.has('ward:manage') || (access.has('master:edit') && access.has('ipd:view')),
    },
    { label: 'Triage scale', to: '/triage-setup', visible: access.has('emergency:view') },
    { label: 'Payers', to: '/payers', visible: access.has('master:view') && access.has('insurance:view') },
    {
      label: 'OT set-up',
      to: '/ot-setup',
      visible: access.has('ot:configure') || (access.has('master:edit') && access.has('ot:view')),
    },
    { label: 'HR set-up', to: '/hr-setup', visible: access.has('hr:configure') },
    { label: 'Privacy notice', to: '/privacy-notice', visible: access.has('privacy_notice:edit') },
    { label: 'Settings', to: '/settings', visible: access.has('settings:view') },
    { label: 'Users', to: '/users', visible: access.has('user:view') },
    { label: 'Roles', to: '/roles', visible: access.has('role:view') },
    { label: 'Audit log', to: '/audit', visible: access.has('audit:view') },
    { label: 'Record access review', to: '/record-access', visible: access.has('privacy:review') },
    {
      label: 'Sensitive records',
      to: '/sensitive-records',
      visible: access.has('sensitive_record:configure'),
    },
    { label: 'Retention', to: '/retention', visible: access.has('retention:manage') },
    { label: 'Copy configuration', to: '/configuration-copy', visible: access.has('configuration:copy') },
    { label: 'Single sign-on', to: '/sso', visible: access.has('sso:manage') },
    { label: 'Integrations', to: '/integrations', visible: access.has('integration:manage') },
    { label: 'Lab analyzers', to: '/lab-analyzers', visible: access.has('lab:process') },
    { label: 'ABDM', to: '/abdm', visible: access.has('abdm:view') },
    { label: 'Accounting export', to: '/accounting', visible: access.has('accounting:export') },
    { label: 'Bank files', to: '/bank-files', visible: access.has('bank_file:export') },
    {
      label: 'Attendance devices',
      to: '/attendance-devices',
      visible: access.has('biometric_device:manage'),
    },
    { label: 'Data export', to: '/data-export', visible: access.organizationWide('organization:export') },
    { label: 'Subscription', to: '/subscription', visible: access.has('subscription:view') },
    {
      label: 'Support access',
      to: '/support-access',
      visible: access.organizationWide('support_access:approve'),
    },
    { label: 'My account', to: '/account', visible: true },
  ];
  return (
    <AppShell
      product="Hospital Platform"
      nav={nav}
      onSwitchWorkplace={onSwitch}
      banner={
        <SubscriptionBanner
          status={me?.subscriptionStatus ?? null}
          canView={access.has('subscription:view')}
        />
      }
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

/** Every user sees why changes are refused; people who can view the subscription get a link to it. */
function SubscriptionBanner({ status, canView }: { status: string | null; canView: boolean }) {
  if (!status || !['past_due', 'expired', 'restricted', 'suspended', 'cancelled'].includes(status))
    return null;
  const notice = subscriptionNotice({
    status: status as never,
    trialEndsAt: null,
    readOnlyUntil: null,
    outstandingMinor: 0,
  });
  if (!notice) return null;
  const text =
    status === 'past_due'
      ? 'A subscription payment is overdue. Ask your organization owner to pay it to avoid read-only mode.'
      : status === 'cancelled'
        ? 'The subscription has ended. Records can be viewed and exported, but not changed.'
        : notice.text;
  return (
    <Alert tone={notice.tone}>
      {text}{' '}
      {canView && (
        <Link to="/subscription" className="font-medium underline">
          View subscription
        </Link>
      )}
    </Alert>
  );
}

const rootRoute = createRootRoute({ component: Root });
const tokenSearch = z.object({ token: z.string().catch('') });

function SsoCallbackRoute() {
  const navigate = useNavigate();
  return <SsoCallbackPage onAuthenticated={() => void navigate({ to: '/' })} />;
}

function LoginRoute() {
  const navigate = useNavigate();
  return (
    <LoginFlow
      sso
      onAuthenticated={() => void navigate({ to: '/' })}
      links={
        <span className="flex flex-col gap-1">
          <Link to="/forgot-password" className="text-teal-700 hover:underline">
            Forgot your password?
          </Link>
          <Link to="/signup" className="text-teal-700 hover:underline">
            New here? Start a free trial
          </Link>
        </span>
      }
    />
  );
}

const routes = [
  createRoute({ getParentRoute: () => rootRoute, path: '/login', component: LoginRoute }),
  createRoute({ getParentRoute: () => rootRoute, path: '/sso/callback', component: SsoCallbackRoute }),
  createRoute({ getParentRoute: () => rootRoute, path: '/signup', component: SignupPage }),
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
    component: function Reset() {
      const { token } = useSearch({ strict: false }) as { token: string };
      const navigate = useNavigate();
      return <ResetPasswordPage token={token} onDone={() => void navigate({ to: '/login' })} />;
    },
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/accept-invitation',
    validateSearch: tokenSearch,
    component: function Accept() {
      const { token } = useSearch({ strict: false }) as { token: string };
      const navigate = useNavigate();
      return <AcceptInvitationPage token={token} onDone={() => void navigate({ to: '/login' })} />;
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/', component: DashboardPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/patients', component: PatientsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/patients/new', component: RegisterPatientPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/patients/$id',
    component: function Detail() {
      const { id } = useParams({ strict: false }) as { id: string };
      return <PatientRecordPage key={id} id={id} />;
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/appointments', component: AppointmentsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/queue', component: QueuePage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/queue-display',
    validateSearch: z.object({ branchId: z.string().catch('') }),
    component: function Board() {
      const { branchId } = useSearch({ strict: false }) as { branchId: string };
      return <QueueDisplayPage branchId={branchId} />;
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/visits', component: VisitsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/worklist', component: WorklistPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/visits/$id',
    component: function Detail() {
      const { id } = useParams({ strict: false }) as { id: string };
      return <VisitPage key={id} id={id} />;
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/lab', component: LabPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/radiology', component: RadiologyPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/investigations-setup',
    component: InvestigationsSetupPage,
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/bills', component: BillsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/beds', component: BedBoardPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/admissions', component: AdmissionsPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/admissions/$id',
    component: function Admission() {
      const { id } = useParams({ strict: false }) as { id: string };
      return <AdmissionPage id={id} />;
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/ward-setup', component: WardSetupPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/emergency', component: EmergencyBoardPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/emergency/$id',
    component: function EmergencyCase() {
      const { id } = useParams({ strict: false }) as { id: string };
      return <EmergencyCasePage id={id} />;
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/triage-setup', component: TriageSetupPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/medical-records', component: MedicalRecordsPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/medical-records/$admissionId',
    component: function RecordFile() {
      const { admissionId } = useParams({ strict: false }) as { admissionId: string };
      return <RecordFilePage admissionId={admissionId} />;
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/my-deficiencies', component: MyDeficienciesPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/insurance', component: InsuranceDeskPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/payers', component: PayersPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/ot', component: OtListPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/items', component: ItemsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/indents', component: IndentsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/transfers', component: TransfersPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/assets', component: AssetsPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/assets/$id',
    component: function AssetRoute() {
      const { id } = useParams({ strict: false }) as { id: string };
      return <AssetPage id={id} />;
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/housekeeping', component: HousekeepingPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/ambulance', component: AmbulancePage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/employees', component: EmployeesPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/employees/$id',
    component: function EmployeeRoute() {
      const { id } = useParams({ strict: false }) as { id: string };
      return <EmployeePage key={id} id={id} />;
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/hr-setup', component: HrSetupPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/rosters', component: RostersPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/attendance', component: AttendancePage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/leave', component: LeavePage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/payroll', component: PayrollPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/payroll/$id',
    component: function PayrollRunRoute() {
      const { id } = useParams({ strict: false }) as { id: string };
      return <PayrollRunPage key={id} id={id} />;
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/my-hr', component: MyHrPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/analytics', component: AnalyticsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/record-access', component: RecordAccessPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/sensitive-records',
    component: SensitiveRecordsPage,
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/retention', component: RetentionPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/configuration-copy',
    component: ConfigurationCopyPage,
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/sso', component: SsoSettingsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/integrations', component: IntegrationsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/lab-analyzers', component: LabInterfacePage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/abdm', component: AbdmPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/accounting', component: AccountingPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/bank-files', component: BankFilesPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/attendance-devices', component: DevicesPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/data-export', component: DataExportPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/reports', component: ReportLibraryPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/scheduled-reports',
    component: ScheduledReportsPage,
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/ot-setup', component: OtSetupPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/surgeries/$id',
    component: function SurgeryRoute() {
      const { id } = useParams({ strict: false }) as { id: string };
      return <SurgeryPage id={id} />;
    },
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/preauthorizations/$id',
    component: function Preauth() {
      const { id } = useParams({ strict: false }) as { id: string };
      return <PreauthPage id={id} />;
    },
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/claims/$id',
    component: function ClaimRoute() {
      const { id } = useParams({ strict: false }) as { id: string };
      return <ClaimPage id={id} />;
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/ipd-reports', component: IpdReportsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/station', component: StationPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/ward-supply', component: WardSupplyPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/pharmacy', component: PharmacyPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/stock', component: StockPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/purchasing', component: PurchasingPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/stock-reports', component: StockReportsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/pharmacy-setup', component: PharmacySetupPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/cash-desk', component: CashDeskPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/finance-reports', component: FinanceReportsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/revenue-share', component: RevenueSharePage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/my-share', component: MySharePage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/bills/$id/print',
    validateSearch: z.object({ receipt: z.string().optional().catch(undefined) }),
    component: function Print() {
      const { id } = useParams({ strict: false }) as { id: string };
      const { receipt } = useSearch({ strict: false }) as { receipt?: string };
      return <BillPrintPage id={id} receipt={receipt} />;
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/waitlist', component: WaitlistPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/doctor-leave', component: DoctorLeavePage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/notifications', component: NotificationsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/privacy-notice', component: PrivacyNoticePage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/organization', component: OrganizationPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/hospitals', component: HospitalsPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/hospitals/$id',
    component: function Detail() {
      const { id } = useParams({ strict: false }) as { id: string };
      return <HospitalDetailPage id={id} />;
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/branches', component: BranchesPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/branches/$id',
    component: function Detail() {
      const { id } = useParams({ strict: false }) as { id: string };
      return <BranchDetailPage id={id} />;
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/departments', component: DepartmentsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/masters', component: MasterDataPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/masters/$resource',
    component: function Master() {
      const { resource } = useParams({ strict: false }) as { resource: string };
      if (!(resource in MASTERS)) return <Alert>Unknown list.</Alert>;
      return <MasterListPage key={resource} resource={resource as MasterResource} />;
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/doctors', component: DoctorsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/clinical-templates', component: TemplatesPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/clinical-templates/$id',
    component: function Detail() {
      const { id } = useParams({ strict: false }) as { id: string };
      return <TemplateDetailPage id={id} />;
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/settings', component: SettingsPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/users', component: UsersPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/users/$id',
    component: function Detail() {
      const { id } = useParams({ strict: false }) as { id: string };
      return <UserDetailPage id={id} />;
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/roles', component: RolesPage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/roles/$id',
    component: function Detail() {
      const { id } = useParams({ strict: false }) as { id: string };
      return <RoleDetailPage id={id} />;
    },
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/audit', component: AuditPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/support-access', component: SupportAccessPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/subscription', component: SubscriptionPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/account', component: AccountPage }),
] as const;

export const router = createRouter({ routeTree: rootRoute.addChildren([...routes]) });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
