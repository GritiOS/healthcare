# Phase 08 – Appointment Management

Status: **Done** (approved 2026-12-12) · Date: 2026-12-12 · Roadmap row 08 · Modules: E (appointments), part of F (tokens and queue),
Scheduling service, Notification service (ADJ-06), public booking page (ADJ-07)

## 1. Objective

Book patients into doctors' schedules at the desk, by phone or online; keep the day's calendar, tokens and waiting
queue; handle leave, reschedules, cancellations, no-shows and the waitlist; and send confirmations and reminders.
Phase 09 turns a check-in into a visit (encounter) and runs the consultation.

## 2. Product-owner decisions

| # | Decision |
|---|---|
| P8-1 (D-15) | **Email now, SMS/WhatsApp later** (2026-12-12). The notification service has email, SMS and WhatsApp channels behind one interface; only email is connected. SMS/WhatsApp messages are recorded as skipped ("channel not configured") until a DLT-registered provider is chosen. The online booking page verifies patients by an email code. |
| — | Phase 07 approved 2026-12-12. Routine choices below follow the recommended option (product-owner instruction). |

Recommended options taken (routine):

| # | Choice |
|---|---|
| R8-1 | Online bookings do **not** create patients. The verified requester's name, sex, birth year, mobile and email are kept on the appointment; reception links or registers the patient (with the Phase 07 duplicate check) at check-in. Public input never creates or reveals a patient record. |
| R8-2 | Online booking is off until a branch turns it on, and each doctor opts in on their profile. It is a subscription feature (`feature.online_booking`, enabled by default; plans may turn it off). |
| R8-3 | Patients can cancel online bookings from the link in their email; rescheduling is done by reception (or by cancelling and booking again). |
| R8-4 | Tokens are numbered per doctor, branch and day. Queue order is a branch setting: arrival order (default) or appointments first; a priority flag (with reason) moves a patient to the front. Queue display boards are Phase 09. |
| R8-5 | Message texts are built in (no clinical content; date, time, doctor, place and number only). Editable templates arrive with SMS/WhatsApp. |
| R8-6 | Email is counted against `limit.email_monthly`. Reminders stop when the quota is used up; confirmations, cancellations and verification codes are always sent. |

## 3. Scope

1. **Slots** from doctor availability (Phase 06), minus branch holidays and doctor leave/blocks, in the branch time
   zone (`general.timeZone`). Capacity per slot and overbooking per session are branch settings.
2. **Doctor leave and blocks** (whole days or time ranges, one branch or all). Creating leave lists the appointments it
   affects for rescheduling; they are never cancelled automatically.
3. **Appointments**: number from `numbering.appointment`; patient, doctor, branch, visit type, time, source (desk,
   phone, online), notes. Book, confirm/reject (online requests), reschedule (old one kept as *Rescheduled*, linked),
   cancel with reason, check in, mark no-show and undo the same day.
4. **Tokens and queue**: check-in of an appointment or a walk-in issues a token and a queue entry; staff call, recall,
   complete, mark *left*, and return a patient to the queue.
5. **Waitlist** per doctor or department with a date range; free slots show matching waitlist entries; booking from the
   waitlist closes the entry.
6. **Notification service**: queued messages with channel, template, recipient, schedule, status and attempts;
   dispatched by the worker; email adapter (existing SMTP), SMS/WhatsApp ports not connected; per-patient email opt-out;
   delivery log for administrators.
7. **Messages**: booking confirmation, request received, confirmed, rescheduled, cancelled, reminder (hours before,
   branch setting, 0 = off), email verification code.
8. **Public booking page** (`apps/booking`): organization link → branch → doctor → date → slot → email code → details →
   confirmation; manage link to view and cancel.
9. **Calendar**: day view by doctor for a branch, list view for a date range; patient record gains an Appointments tab
   and appointment events in the timeline.
10. **Jobs**: notification dispatch (every minute), no-show marking after session end plus grace (every 15 minutes).
11. Patient merge moves appointments, queue entries and waitlist entries (Phase 07 registry).

Deferred: SMS/WhatsApp providers (D-15 follow-up), payment at booking (Phase 13), queue display boards and encounters
(Phase 09), recurring appointment series, calendar export, patient portal and patient rescheduling online (ADJ-07),
resource/room scheduling (Phase 15).

## 4. Rules

| # | Rule |
|---|---|
| AP-01 | A slot takes at most the configured capacity of active appointments (requested, booked, checked in). More needs an explicit overbook with a reason, within the per-session overbook limit. Bookings for the same doctor and day are serialized, so two desks cannot take the last place. |
| AP-02 | No booking on a branch holiday, during doctor leave, outside the doctor's availability, or in the past. Staff may book up to `appointments.bookingHorizonDays` ahead; online up to `booking.maxDaysAhead` with `booking.minNoticeHours` notice. |
| AP-03 | Cancellation needs a reason. Cancelled, rescheduled and fulfilled appointments are final (database trigger). |
| AP-04 | Rescheduling creates a new appointment linked both ways; the original keeps its time and becomes *Rescheduled*. |
| AP-05 | Leave never cancels appointments; it lists them. Booking into leave is refused. |
| AP-06 | Check-in needs a linked patient (online requests are linked or registered first) and is allowed on the appointment day only. It issues one token per appointment. |
| AP-07 | No-show is set by the job once the session has ended plus `appointments.noShowGraceMinutes`; staff can undo it the same day. |
| AP-08 | Tokens are unique per branch, doctor and day and never reused. |
| AP-09 | Messages carry no clinical content. Recipients who opted out of email get none; patients without an email get none. SMS/WhatsApp are recorded as skipped. |
| AP-10 | Public endpoints reveal no patient data: slots show only availability. Verification codes: 6 digits, 10 minutes, 5 attempts; requests are rate-limited per address and per IP. At most `booking.maxActivePerContact` active online bookings per email. |
| AP-11 | Read-only subscription states refuse new bookings (staff and online); cancellations and check-ins still work. |

## 5. Permissions

| Key | Meaning | Default roles |
|---|---|---|
| `appointment:view` | Calendar, appointments, queue, waitlist | Owner, Hospital Admin, Branch Admin, Department Head, Receptionist, Doctor, Nurse, Billing Executive |
| `appointment:book` | Book, confirm, reschedule, cancel, check in, no-show, link patient, waitlist | Owner, Hospital Admin, Branch Admin, Receptionist, Doctor |
| `queue:manage` | Walk-in tokens, call, complete, left | Owner, Hospital Admin, Branch Admin, Receptionist, Doctor, Nurse |
| `schedule:edit` (Phase 06) | Doctor leave and blocks | Owner, Hospital Admin, Branch Admin |
| `notification:view` | Delivery log | Owner, Hospital Admin, Branch Admin |

Online booking settings use `settings:edit`; the doctor's online-booking flag uses `user:edit` (doctor profile).

## 6. Acceptance criteria

| # | Criterion |
|---|---|
| AC-01 | Slots follow availability, holidays, leave and time zone; capacity and overbooking AP-01/AP-02, including two concurrent bookings for the last place. |
| AC-02 | Book, confirm, reschedule, cancel, check in, no-show and undo with audit, optimistic locking and the final-status trigger. |
| AC-03 | Leave lists affected appointments and blocks booking (AP-05). |
| AC-04 | Tokens and queue: walk-in and appointment check-in, order setting, priority, call/complete/left (AP-08). |
| AC-05 | Waitlist entries match freed slots and close when booked. |
| AC-06 | Notifications: confirmation and reminder queued, dispatched by email, opt-out, quota, SMS skipped, cancellation removes pending reminders. |
| AC-07 | Public booking: disabled by default, email code, slot booking, request/auto-confirm, manage link cancel, limits, no patient data exposed, read-only subscription refused. |
| AC-08 | Permissions, tenant isolation, merge moves appointments. |
| AC-09 | Browser tests: desk booking → reschedule → check-in → queue call; online booking with the emailed code → reception links the patient. |
