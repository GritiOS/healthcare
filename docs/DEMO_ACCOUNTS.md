# Demo accounts on your own computer

Try the whole product on your own computer with one ready-made demo hospital and one sign-in for every role.
Everything runs locally: the links below work only while `pnpm local:start` is running on the same computer.

> **Local only.** The demo password is written in this public document. The seed refuses to run unless
> `APP_ENV` is `local`, `dev` or `test`. Never run it on a server that others can reach, and never enter real
> patient details: register made-up patients only (D-18, synthetic data outside production).

## 1. Prerequisites (once)

| Tool | How to get it |
|---|---|
| Git | macOS: `xcode-select --install` · Windows: git-scm.com |
| Node.js 22.12 or later (24 recommended) | nodejs.org, or `nvm install` in the project folder (reads `.nvmrc`) |
| pnpm 10 | `corepack enable` (comes with Node.js) |
| Docker Desktop | docker.com, then start it and wait until it says it is running |

## 2. Run it

In Terminal (macOS) or PowerShell (Windows):

```bash
git clone https://github.com/GritiOS/healthcare.git
```

```bash
cd healthcare
```

```bash
pnpm install
```

```bash
pnpm local:setup
```

```bash
pnpm local:start
```

`pnpm local:setup` takes a few minutes the first time. It starts PostgreSQL, Redis and Mailpit in Docker,
creates `apps/api/.env` with new local secrets, builds the code, migrates the database and creates the demo
hospital with all the accounts below. Run it again whenever you pull new code: it keeps the accounts that exist
and adds what is missing.

`pnpm local:start` runs the API, the background worker and the three web apps, and prints the links after a few
seconds. Keep that window open while you use the product; press Ctrl+C there to stop.

If you cloned the project before, run `git pull` in the `healthcare` folder first, then `pnpm install` and
`pnpm local:setup`.

## 3. Links

| What | Link |
|---|---|
| Staff app (all hospital roles) | http://localhost:5173 |
| Platform console (Super Admin, Support) | http://localhost:5174 |
| Patient booking page | http://localhost:5175/demo-hospital |
| Emails the product sends (Mailpit) | http://localhost:8025 |
| API health | http://localhost:3000/health/ready |
| API reference | http://localhost:3000/api/docs |

## 4. Accounts

**Password for every account: `Demo@Hospital2026`**

### Platform console: http://localhost:5174

| Email | Role |
|---|---|
| superadmin@demo.test | Super Admin |
| support@demo.test | SaaS Support Admin |

Platform staff always need an authenticator app (security rule, not a demo setting). At the first sign-in the
console shows a key: add it to Google Authenticator, Microsoft Authenticator or a similar app, then type the
6-digit code it shows. Later sign-ins ask only for the code.

### Staff app: http://localhost:5173

Organization **Demo City Care Hospital**: hospital **City Care Hospital**, branch **Main campus**, department
**General Medicine**. Staff sign in with email and password only (two-step sign-in is off for this organization;
the owner can turn it on under Settings).

| Email | Role | Works in |
|---|---|---|
| owner@demo.test | Hospital Owner | Organization |
| hospital.admin@demo.test | Hospital Admin | Organization |
| branch.admin@demo.test | Branch Admin | Main campus |
| department.head@demo.test | Department Head | General Medicine |
| receptionist@demo.test | Receptionist | Main campus |
| doctor@demo.test | Doctor | Main campus |
| nurse@demo.test | Nurse | General Medicine |
| lab.technician@demo.test | Lab Technician | Main campus |
| pathologist@demo.test | Pathologist | Main campus |
| radiologist@demo.test | Radiologist | Main campus |
| radiology.technician@demo.test | Radiology Technician | Main campus |
| pharmacist@demo.test | Pharmacist | Main campus |
| billing.executive@demo.test | Billing Executive | Main campus |
| accountant@demo.test | Accountant | City Care Hospital |
| insurance.executive@demo.test | Insurance Executive | Main campus |
| ot.coordinator@demo.test | OT Coordinator | Main campus |
| inventory.manager@demo.test | Inventory Manager | City Care Hospital |
| store.keeper@demo.test | Store Keeper | Main campus |
| purchase.officer@demo.test | Purchase Officer | City Care Hospital |
| biomedical.engineer@demo.test | Biomedical Engineer | Main campus |
| housekeeping.supervisor@demo.test | Housekeeping Supervisor | Main campus |
| nursing.supervisor@demo.test | Nursing Supervisor | General Medicine |
| medical.records.officer@demo.test | Medical Records Officer | Main campus |
| hr.manager@demo.test | HR Manager | Organization |
| privacy.officer@demo.test | Privacy Officer | Organization |

Each account has its role's default permissions ([ROLE_PERMISSION_MATRIX.md](ROLE_PERMISSION_MATRIX.md)), so
the menu differs per role. The owner sees every screen.

## 5. What the demo hospital has

- The Enterprise plan, so every module is switched on (set without a SaaS invoice).
- **Demo Doctor** (General Medicine, prescriber) with a clinic every day 08:00–20:00 in 15-minute slots, and
  online booking on at Main campus. The appointment day view and the booking page therefore have free slots.
- No patients. Register made-up ones, for example as `receptionist@demo.test` under Patients.
- No real email goes out. Invitations, password resets and booking codes appear in Mailpit
  (http://localhost:8025). To try the booking page, book with any email address and read the code in Mailpit.

A step-by-step day for every role: [DEMO_WALKTHROUGH.md](DEMO_WALKTHROUGH.md).

To try something as a role, sign out (top right) and sign in with another account. A private browser window
keeps a second account signed in at the same time.

## 6. Problems

| Problem | What to do |
|---|---|
| "This site can't be reached" on a localhost link | `pnpm local:start` is not running, or has not finished starting: wait for the list of links. |
| "port is already allocated" or "address already in use" | Another program uses that port (5432, 6379, 1025, 8025, 3000, 5173, 5174 or 5175). Stop it, for example a Homebrew PostgreSQL with `brew services stop postgresql`, then run the command again. |
| `docker` errors, or `command not found: docker` | Start Docker Desktop and wait until it says it is running; then open a new Terminal window. |
| "Internal error" when signing in | The database is not running (after a restart of the computer or Docker Desktop). `pnpm local:start` starts it; with an older copy of the project, run `docker compose -f infra/docker/compose.yaml up -d postgres redis mailpit` first. |
| The API stops at start with a configuration error | An old `apps/api/.env` from an earlier set-up: delete it and run `pnpm local:setup` again. |
| Start again from an empty database | `docker compose -f infra/docker/compose.yaml down -v`, delete `apps/api/.env`, then `pnpm local:setup`. |
| Stop the Docker services | `pnpm db:down` (the data stays for next time). |

Another password for newly created demo accounts: set `DEMO_PASSWORD` when running the seed, for example
`DEMO_PASSWORD='Another long phrase 2026' pnpm local:setup` (12 or more characters; accounts that already exist
keep theirs).
