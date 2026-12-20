import type { INestApplication } from '@nestjs/common';
import { OWNER_ROLE_KEY, ROLE_TEMPLATES, type RoleTemplateKey } from '@hms/permissions';
import { sql } from 'drizzle-orm';
import type { AddressInfo } from 'node:net';
import { v7 } from 'uuid';
import { createHttpApp } from './bootstrap';
import { PlatformUsersService } from './modules/access';
import { SubscriptionsService } from './modules/subscriptions';
import { TenantsService } from './modules/tenants';
import type { Env } from './platform/config';
import { RequestContextStore } from './platform/context';
import { DatabaseService } from './platform/database';
import { MailService } from './platform/mail';

/**
 * Demo accounts for trying the product on a developer machine (docs/DEMO_ACCOUNTS.md): a demo organization on the
 * Enterprise plan with one hospital, one branch and a General Medicine department, its owner, one user for every
 * other role template, and the two platform roles. Every account shares one demo password. Synthetic data only;
 * refused outside local, dev and test. Running it again keeps what exists and adds what is missing.
 */
export const DEMO_PASSWORD = 'Demo@Hospital2026';
export const DEMO_SLUG = 'demo-hospital';
const DOMAIN = 'demo.test';
const DEPARTMENT = { code: 'GENMED', name: 'General Medicine' };

export interface DemoAccount {
  email: string;
  name: string;
  role: string;
  scope: string;
  app: 'staff' | 'platform';
  status: 'created' | 'existing';
}

const emailOf = (key: string) => `${key.replace(/_/g, '.')}@${DOMAIN}`;

/** Runs the API in this process on a free port (mail kept in memory) and seeds through it. */
export async function seedDemo(env: Env, password = DEMO_PASSWORD): Promise<DemoAccount[]> {
  if (!['local', 'dev', 'test'].includes(env.APP_ENV))
    throw new Error(`seed-demo runs only with APP_ENV local, dev or test (here: ${env.APP_ENV}).`);
  const app = await createHttpApp(
    {
      ...env,
      MAIL_TRANSPORT: 'memory',
      AUTH_IP_LIMIT_FACTOR: Math.max(env.AUTH_IP_LIMIT_FACTOR, 1000),
      LOG_LEVEL: 'warn',
    },
    { logger: false },
  );
  await app.listen(0, '127.0.0.1');
  try {
    return await new DemoSeeder(app, password).run();
  } finally {
    await app.close();
  }
}

class DemoSeeder {
  private readonly base: string;
  private readonly mail: MailService;
  private readonly db: DatabaseService;
  private readonly accounts: DemoAccount[] = [];

  constructor(
    private readonly app: INestApplication,
    private readonly password: string,
  ) {
    const { port } = app.getHttpServer().address() as AddressInfo;
    this.base = `http://127.0.0.1:${port}`;
    this.mail = app.get(MailService);
    this.db = app.get(DatabaseService);
  }

  private async call<T = Record<string, unknown>>(
    method: string,
    path: string,
    opts: { token?: string; body?: unknown; expect?: number[] } = {},
  ): Promise<T> {
    const res = await fetch(`${this.base}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    const text = await res.text();
    if (!(opts.expect ?? [200, 201, 204]).includes(res.status))
      throw new Error(`${method} ${path} answered ${res.status}: ${text.slice(0, 500)}`);
    return (text ? JSON.parse(text) : {}) as T;
  }

  private tokenFromMail(email: string, path: string): string {
    const message = [...this.mail.outbox].reverse().find((m) => m.to === email);
    const match = message?.text.match(new RegExp(`${path}\\?token=([A-Za-z0-9_-]+)`));
    if (!match) throw new Error(`No ${path} email for ${email}.`);
    return match[1]!;
  }

  private async existingEmails(emails: string[]): Promise<Set<string>> {
    const r = await this.db.platformTransaction((db) =>
      db.execute<{ email: string }>(
        sql`SELECT email FROM identity.users WHERE email IN (${sql.join(
          emails.map((e) => sql`${e}`),
          sql`, `,
        )})`,
      ),
    );
    return new Set(r.rows.map((x) => x.email));
  }

  private async session(email: string, tenantId: string): Promise<string> {
    const login = await this.call<{ status: string; accessToken?: string }>('POST', '/api/v1/auth/login', {
      body: { email, password: this.password },
    });
    if (login.status !== 'authenticated' || !login.accessToken)
      throw new Error(`${email} did not sign in with the demo password (${login.status}).`);
    const workplace = await this.call<{ accessToken: string }>('POST', '/api/v1/auth/workplace', {
      token: login.accessToken,
      body: { kind: 'tenant', tenantId },
    });
    return workplace.accessToken;
  }

  async run(): Promise<DemoAccount[]> {
    await this.platformUsers();
    const t = await this.tenant();
    const owner = await this.session(emailOf('owner'), t.tenantId);
    const departmentId = await this.department(owner, t.branchId);
    await this.staff(owner, { ...t, departmentId });
    await this.booking(owner, t.branchId);
    return this.accounts;
  }

  // ------------------------------------------------------------------------------------------ platform
  private async platformUsers() {
    const users = [
      { key: 'superadmin', name: 'Demo Super Admin', role: 'super_admin' as const, label: 'Super Admin' },
      {
        key: 'support',
        name: 'Demo Support Admin',
        role: 'support_admin' as const,
        label: 'SaaS Support Admin',
      },
    ];
    const existing = await this.existingEmails(users.map((u) => emailOf(u.key)));
    for (const u of users) {
      const email = emailOf(u.key);
      const { link } = existing.has(email)
        ? { link: undefined }
        : await this.app
            .get(PlatformUsersService)
            .invite({ email, name: u.name, role: u.role }, { returnLink: true });
      if (link) {
        const token = new URL(link).searchParams.get('token')!;
        await this.call('POST', '/api/v1/auth/password/reset', { body: { token, password: this.password } });
      }
      this.accounts.push({
        email,
        name: u.name,
        role: u.label,
        scope: 'Platform',
        app: 'platform',
        status: link ? 'created' : 'existing',
      });
    }
  }

  // ------------------------------------------------------------------------------------------ organization
  private async tenant(): Promise<{ tenantId: string; hospitalId: string; branchId: string }> {
    const found = await this.db.platformTransaction((db) =>
      db.execute<{ id: string }>(sql`SELECT id FROM platform.tenants WHERE slug = ${DEMO_SLUG}`),
    );
    const email = emailOf('owner');
    if (found.rows[0]) {
      const tenantId = found.rows[0].id;
      const place = await this.db.tenantTransaction(tenantId, (db) =>
        db.execute<{ hospital_id: string; branch_id: string }>(
          sql`SELECT b.hospital_id, b.id AS branch_id FROM app.branches b ORDER BY b.created_at LIMIT 1`,
        ),
      );
      this.ownerAccount(email, 'existing');
      return { tenantId, hospitalId: place.rows[0]!.hospital_id, branchId: place.rows[0]!.branch_id };
    }
    const address = {
      line1: '1 Demo Road',
      city: 'Bengaluru',
      state: 'Karnataka',
      postalCode: '560001',
      country: 'IN',
    };
    const created = await RequestContextStore.run({ requestId: v7() }, () =>
      this.app.get(TenantsService).register({
        slug: DEMO_SLUG,
        customerCategory: 'hospital',
        organization: {
          legalName: 'Demo City Care Hospital Pvt Ltd',
          displayName: 'Demo City Care Hospital',
          contactEmail: `office@${DOMAIN}`,
          contactPhone: '+919800000000',
          address,
        },
        hospital: { code: 'CITY', name: 'City Care Hospital' },
        branch: { code: 'CITY-1', name: 'Main campus', type: 'hospital', address },
        owner: { name: 'Demo Hospital Owner', email },
      }),
    );
    await this.call('POST', '/api/v1/auth/invitations/accept', {
      body: { token: this.tokenFromMail(email, '/accept-invitation'), password: this.password },
    });
    // The whole product is on show: Enterprise plan, without a SaaS invoice.
    const subscriptions = this.app.get(SubscriptionsService);
    await RequestContextStore.run({ requestId: v7() }, async () => {
      const sub = await subscriptions.current(created.id);
      await subscriptions.changePlan(
        created.id,
        { planCode: 'enterprise', billingCycle: 'annual', issueInvoice: false },
        sub.version,
      );
    });
    this.ownerAccount(email, 'created');
    return { tenantId: created.id, hospitalId: created.hospitalId, branchId: created.branchId };
  }

  private ownerAccount(email: string, status: DemoAccount['status']) {
    this.accounts.push({
      email,
      name: 'Demo Hospital Owner',
      role: ROLE_TEMPLATES[OWNER_ROLE_KEY].name,
      scope: 'Organization',
      app: 'staff',
      status,
    });
  }

  private async department(token: string, branchId: string): Promise<string> {
    const list = await this.call<{ data: { id: string; code: string }[] }>(
      'GET',
      `/api/v1/departments?branchId=${branchId}`,
      { token },
    );
    const existing = list.data.find((d) => d.code === DEPARTMENT.code);
    if (existing) return existing.id;
    const created = await this.call<{ id: string }>('POST', '/api/v1/departments', {
      token,
      body: { branchId, ...DEPARTMENT, kind: 'clinical' },
    });
    return created.id;
  }

  // ------------------------------------------------------------------------------------------ staff
  private async staff(
    token: string,
    place: { tenantId: string; hospitalId: string; branchId: string; departmentId: string },
  ) {
    const roles = await this.call<{ data: { id: string; key: string | null }[] }>('GET', '/api/v1/roles', {
      token,
    });
    const keys = (Object.keys(ROLE_TEMPLATES) as RoleTemplateKey[]).filter((k) => k !== OWNER_ROLE_KEY);
    const existing = await this.existingEmails(keys.map(emailOf));
    for (const key of keys) {
      const template = ROLE_TEMPLATES[key];
      const email = emailOf(key);
      const name = `Demo ${template.name}`;
      const scope = template.defaultScope;
      const scopeLabel = {
        organization: 'Organization',
        hospital: 'City Care Hospital',
        branch: 'Main campus',
        department: 'General Medicine',
      }[scope];
      const account = { email, name, role: template.name, scope: scopeLabel, app: 'staff' as const };
      if (existing.has(email)) {
        this.accounts.push({ ...account, status: 'existing' });
        continue;
      }
      const roleId = roles.data.find((r) => r.key === key)?.id;
      if (!roleId) throw new Error(`Role ${key} is missing in the demo organization.`);
      const scopeId = {
        organization: undefined,
        hospital: place.hospitalId,
        branch: place.branchId,
        department: place.departmentId,
      }[scope];
      const doctor = key === 'doctor';
      const invited = await this.call<{ id: string }>('POST', '/api/v1/users/invitations', {
        token,
        body: {
          email,
          name,
          designation: doctor ? 'Consultant physician' : template.name,
          isPrescriber: doctor,
          roles: [{ roleId, scopeType: scope, ...(scopeId ? { scopeId } : {}) }],
        },
      });
      await this.call('POST', '/api/v1/auth/invitations/accept', {
        body: { token: this.tokenFromMail(email, '/accept-invitation'), password: this.password },
      });
      if (doctor)
        await this.call('PUT', `/api/v1/doctors/${invited.id}/profile`, {
          token,
          body: {
            registrationCouncil: 'Demo State Medical Council',
            registrationNumber: 'DEMO-0001',
            departmentIds: [place.departmentId],
            onlineBooking: true,
          },
        });
      this.accounts.push({ ...account, status: 'created' });
    }
  }

  // ------------------------------------------------------------------------------------------ booking
  /**
   * Opens the booking page and the appointment day view: branch hours and the demo doctor's clinic every day
   * 08:00–20:00 in 15-minute slots (wide, so there are slots whenever someone tries it), and online booking on at
   * the branch. Done once: a doctor who already has a schedule keeps it, so a re-run never undoes changes made while
   * trying the product.
   */
  private async booking(token: string, branchId: string) {
    const members = await this.call<{ data: { id: string; email: string }[] }>(
      'GET',
      `/api/v1/users?search=${encodeURIComponent(emailOf('doctor'))}`,
      { token },
    );
    const doctorId = members.data.find((m) => m.email === emailOf('doctor'))?.id;
    if (!doctorId) throw new Error('The demo doctor is missing.');
    const current = await this.call<{ rows: unknown[] }>('GET', `/api/v1/doctors/${doctorId}/availability`, {
      token,
    });
    if (current.rows.length > 0) return;
    const weekdays = [1, 2, 3, 4, 5, 6, 7]; // ISO: Monday … Sunday
    const hours = await this.call<{ sessions: unknown[] }>('GET', `/api/v1/branches/${branchId}/hours`, {
      token,
    });
    if (hours.sessions.length === 0)
      await this.call('PUT', `/api/v1/branches/${branchId}/hours`, {
        token,
        body: { sessions: weekdays.map((weekday) => ({ weekday, opensAt: '08:00', closesAt: '20:00' })) },
      });
    // Yesterday in UTC is never later than today in the hospital's time zone.
    const validFrom = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    await this.call('PUT', `/api/v1/doctors/${doctorId}/availability`, {
      token,
      body: {
        rows: weekdays.map((weekday) => ({
          branchId,
          weekday,
          startsAt: '08:00',
          endsAt: '20:00',
          slotMinutes: 15,
          validFrom,
        })),
      },
    });
    // 428 means someone already set it at this branch: their choice stays.
    await this.call('PUT', '/api/v1/settings/booking.onlineEnabled', {
      token,
      body: { scopeType: 'branch', scopeId: branchId, value: true },
      expect: [200, 428],
    });
  }
}
