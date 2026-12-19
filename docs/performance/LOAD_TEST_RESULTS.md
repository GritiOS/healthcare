# Load and performance results (R16-60)

Budgets: 95% of reads under **500 ms**, 95% of writes under **1 s**, fewer than 1% failed requests, at the peak rate of a
300-bed hospital. Results are recorded for every release (newest first).

## Workload model: peak hour of a 300-bed hospital

| Activity at the peak hour | Basis | Scenario in `load/k6/hospital.js` | Rate (×1) |
|---|---|---|---|
| Patient search at registration | ~135 OPD visits an hour, several searches each, plus phone enquiries | `registration_search` | 3/s |
| New registrations | walk-ins and first visits | `registration_new` | 0.2/s |
| Appointment day view and queue | front desk and doctors' screens refreshing | `appointments_day` | 1/s (2 requests) |
| Visits with a charge | OPD, diagnostics and day-care visits | `visits` | 0.5/s (3 requests) |
| Bill and payment | cash counter | `billing` | 0.3/s (4 requests) |
| Barcode look-up | pharmacy counter, ward supply | `pharmacy_lookup` | 2/s |
| Pharmacy sale | ~150 pharmacy bills an hour | `pharmacy_sale` | 0.3/s |
| Laboratory work list | lab benches refreshing | `lab_worklist` | 1/s |
| Laboratory orders | ~225 samples an hour | `lab_orders` | 0.2/s (2 requests) |
| Patient record views | doctors, nurses, records | `records` | 3/s |
| Sign-in | shift change | `signin` | 0.2/s (3 requests) |

At ×1 this is about **15 requests a second**, which is roughly 150 staff using the system at once, each acting every
10 seconds. The ×2 and ×4 runs show the margin above that.

## How to run

```bash
API_URL=https://api.staging.example.in MAILPIT_URL=https://mail.staging.example.in npx tsx load/seed.ts
```

```bash
k6 run -e SCALE=1 -e DURATION=5m load/k6/hospital.js
```

The seed signs up a separate organization through the API and reads its invitation emails from Mailpit, so it runs only
where mail goes to Mailpit (local, CI or a staging copy), never against production. It sets up services, a lab test, a
medicine with 100,000 units in stock, 200 patients and 20 staff (4 doctors).

## Results

### 2026-12-19 – release candidate 1 (local run)

Environment: one machine with 4 vCPUs and 15 GB memory running the API (Node.js 22, one process), PostgreSQL 16 and
Redis 7 together; k6 1.3.0 on the same machine. Request budgets at their production defaults (600 requests a minute
per user), except the per-address sign-in factor (`AUTH_IP_LIMIT_FACTOR`) raised to 10, because every request came
from one address.

| Run | Requests | Rate | Failed | Reads p95 | Writes p95 | All p99 | Max | Budgets |
|---|---|---|---|---|---|---|---|---|
| ×1, 3 minutes | 2,808 | 15.5/s | 0.00% | 44 ms | 93 ms | 97 ms | 150 ms | **Pass** |
| ×2, 3 minutes | 5,544 | 30.6/s | 0.00% | 78 ms | 89 ms | 147 ms | 942 ms | **Pass** |
| ×4, 2 minutes | 7,368 | 60.8/s | 0.00% | 114 ms | 98 ms | 161 ms | 243 ms | **Pass** |

Every check passed in every run (all 14 request types). The API's own metrics after the runs showed no queue backlog
and no database pool waits.

**What this shows and what it does not.** The API meets its budgets with a wide margin at 4 times the peak model on
modest hardware. It was not run on the production server type, over the internet, or with a year of data; the first
staging run on the target server (the free-tier VM of ADR-0017) must be recorded here before go-live, and repeated
after each release.
