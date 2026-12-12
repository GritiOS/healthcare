# Phase 08 – Appointment Management: Review Report

Date: 2026-12-12 · Reviewer: Claude · Scope: [PHASE_08_APPOINTMENTS.md](PHASE_08_APPOINTMENTS.md)

## 1. Result

Approved by the product owner on 2026-12-12.

**Ready for product-owner approval.** All acceptance criteria pass. P8-1 (email now, SMS/WhatsApp later) and
R8-1 to R8-6 are implemented as written. Messages carry no clinical content, the public page shows no patient data,
leave never cancels appointments, and no appointment is deleted.

| Check | Result |
|---|---|
| Build, type-check, lint, formatting (5 packages, 3 web apps) | Pass |
| Module boundaries (238 modules) | Pass, 0 violations |
| Unit and integration tests | **260 passed** (API 214, contracts 37, permissions 6, UI 3) |
| New Phase 08 tests | 7 scheduling rule unit tests, 18 appointment integration tests, worker wiring test extended to the new jobs, 13 contract tests |
| Browser end-to-end tests (Playwright) | **14 passed** (13 from Phases 04–07, 1 new) |
| OpenAPI | Regenerated: 212 paths (31 new) |

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-01 | Slots from availability, holidays, leave and time zone; capacity and overbooking; concurrent last place | `rules.test.ts`; `appointments.e2e.test.ts` AC-01 (branch time zone, `slot_full`, overbook reason and `overbook_limit`, `not_a_slot`, `too_far`, `past`, two concurrent bookings → one 201 and one 409) | Pass |
| AC-02 | Book, confirm, reschedule, cancel, check in, no-show and undo; audit, locking, final-status trigger | AC-02 (428 without `If-Match`, 412 stale, linked reschedule frees the old slot, reason required, cancelled is final in the API and in the database, manual and automatic no-show, undo) | Pass |
| AC-03 | Leave lists affected appointments and blocks booking | AC-03 (affected list, appointment still booked, `leave` / `block` refused, nurse refused, cancelling the leave reopens slots) | Pass |
| AC-04 | Tokens and queue | AC-04 (check-in today only, tokens 1–3, `already_in_queue`, arrival vs appointments-first, priority first, call/again/left/returned/seen, tokens restart per doctor) | Pass |
| AC-05 | Waitlist | AC-05 (doctor and department matching by date, closed with the appointment on booking, removal with reason) | Pass |
| AC-06 | Notifications | AC-06 (booking and reminder queued, email sent, reminder cancelled on cancellation, masked log; opt-out sends nothing; SMS skipped `channel_not_configured`; at the quota the reminder is skipped `quota_exhausted` while the confirmation is sent) | Pass |
| AC-07 | Public booking | AC-07 (off by default, branch and doctor opt-in, link for staff, code by email, wrong code refused, only start times and availability, `too_soon`, booked with patient actor, manage link follows a clinic reschedule and cancels, request → confirm → link → check in, reject, `too_many_bookings`, read-only subscription refuses bookings but staff can still cancel and add walk-ins) | Pass |
| AC-08 | Permissions, isolation, merge | AC-08 (billing views but cannot book, message log for Branch Admin only, other organization 404, merge moves appointment, token and waitlist entry; timeline shows appointment and queue events) | Pass |
| AC-09 | Browser tests | `e2e/tests/phase08.spec.ts`: register → book from the day view → reschedule → check in (token 1) → queue call; booking page → email code from Mailpit → booked → manage link from the worker's email → reception links the patient → patient Appointments tab | Pass |

Screens captured during the browser run: [`phase08-screens/`](phase08-screens/) (book dialog, day view, check-in,
queue, booking page, booking done, manage page, link patient, patient appointments).

## 3. What was built

| Area | Delivered |
|---|---|
| Database (`0006_appointments.sql`) | See [DATABASE_DESIGN.md](../DATABASE_DESIGN.md) §6.6. Forced RLS, tenant foreign keys, final-status triggers, no `DELETE` grants |
| Appointments module | `SchedulingService` (branch settings, day building, advisory lock per doctor and day), `AppointmentsService`, `QueueService`, `LeavesService`, `WaitlistService`, `AppointmentNotifier`, `PublicBookingService`, `AppointmentJobs`; pure rules in `domain/rules.ts`; tables registered with the patient merge service and timeline |
| Notification platform service | Template registry, queue table with dedupe keys, dispatcher with quota, opt-out and back-off; email channel through the existing mail service |
| Web | Appointments, Queue, Waitlist, Doctor leave, Patient messages; patient Appointments tab; email opt-out; doctor online-booking switch |
| Booking app | `apps/booking`: booking flow and manage page; tokens never in URLs sent to the server (manage token in the fragment, removed from the address bar after reading) |
| Permissions | See [ROLE_PERMISSION_MATRIX.md](../ROLE_PERMISSION_MATRIX.md) §15 |
| Deployment | `BOOKING_APP_URL` (compose, `.env.example`, CORS); booking page on static hosting ([DEPLOYMENT_STRATEGY.md](../DEPLOYMENT_STRATEGY.md) §2) |

## 4. Issues found during implementation and review

| # | Severity | Issue | Fix |
|---|---|---|---|
| F-01 | High | The public booking API read a non-existent tenant column and answered 500 for every clinic. | Reads `display_name`; covered by the AC-07 tests. |
| F-02 | High | The worker could not start: the appointments module needs file storage through the patients module, which the worker did not load. | Worker imports `StorageModule`; the worker wiring test now also resolves the notification and no-show jobs. |
| F-03 | Medium | AP-11 was enforced only for online bookings: a read-only subscription also blocked staff cancellations, check-ins and the queue. | Those actions are allowed in read-only mode; bookings stay refused. Tested. |
| F-04 | Medium | A patient could be given a second walk-in token for the same doctor on the same day. | Refused with `already_in_queue` while a token is waiting, called or left. |
| F-05 | Medium | Staff had no way to find their booking page address (the slug is generated at sign-up). | `GET /api/v1/schedule/online-booking-link` and a card with a copy button on the Appointments page. |
| F-06 | Low | A clinic slug `manage` would hide the booking page's manage path. | Slugs `manage`, `api` and `assets` are reserved. |
| F-07 | Low | The booking app failed to load the shared UI package in development (missing permissions alias). | Alias and dependency added; covered by the browser test. |

## 5. Known limitations (accepted for this phase)

| Item | Plan |
|---|---|
| The notification and no-show jobs loop over every active organization (one transaction each, because row-level security is forced) | Fine for hundreds of organizations. At larger scale, a per-organization queue or a platform-level due index (Phase 16 scale work). |
| SMS and WhatsApp | Recorded as skipped (`channel_not_configured`) until a provider is chosen (D-15). |
| Message texts are built in (English) | Editable and translated templates arrive with SMS/WhatsApp (R8-5). |
| *Fulfilled* status | Set by the consultation in Phase 09; "Seen" in the queue does not complete the appointment. |
| Waiting-room display boards | Phase 09 (R8-4). |
| Reschedule by patients online | Cancel and book again, or call the clinic (R8-3). |
| Leave times entered in the branch time zone assume no daylight-saving change during the day | Indian time zones have none; revisit for other countries. |
| Public page abuse | Codes are rate-limited by IP and email and bookings are limited per address; a CAPTCHA can be added if abuse appears. |

## 6. Decisions needed

| # | Decision | Recommendation |
|---|---|---|
| D-11 | Plan prices and final limits (including `email_monthly`) | Enter in the admin console; no code change needed. |
| Doctor email visibility | Show staff email in the doctor list to all staff? | Keep for now (internal staff). |
| Receptionist merge | Receptionists cannot merge by default | Keep with Branch Admin; grant through a custom role if needed. |
| SMS/WhatsApp provider (D-15 follow-up) | Choose when SMS is wanted; DLT registration is needed for Indian SMS | No action now. |

## 7. Next phase

On approval: **Phase 09 – OPD & consultation** (visit from check-in, consultation workspace, vitals, queue display
board, appointment fulfilment).
