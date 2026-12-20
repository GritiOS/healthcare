# Demo walkthrough: one hospital day, every role

A short, realistic script for testing the product and showing it to users. It follows patients through one day at
**Demo City Care Hospital** on the local demo ([DEMO_ACCOUNTS.md](DEMO_ACCOUNTS.md): every account uses the
password `Demo@Hospital2026`). Use made-up patients only.

Tips: sign in at http://localhost:5173; use a private browser window to keep a second role signed in; emails
(booking codes, prescriptions, reports) arrive in Mailpit at http://localhost:8025.

## Day 0 – Set-up (owner, about 30 minutes, once)

The demo hospital starts empty. Sign in as **owner@demo.test** and create what the day needs:

| Menu | Create |
|---|---|
| Master data | Specialty *General medicine*; service categories *Consultations*, *Procedures*, *Laboratory*, *Radiology*, *Room charges*; services with prices: *OPD consultation* ₹500, *Wound dressing* ₹300, *Complete blood count* (laboratory, with results *Haemoglobin* and *Total leucocyte count*), *X-ray chest PA* (radiology), *General ward bed (per day)* ₹1,500; diagnosis terms such as *Acute pharyngitis*, *Viral fever* |
| Ward set-up | Bed category *General* (priced by *General ward bed*), ward *General Ward* with beds GW-1 to GW-4; an *Emergency bays* ward with bay E1; medicine frequencies (e.g. *TDS* at 08:00, 14:00, 20:00) |
| Triage scale | Categories *Immediate* (0 min), *Urgent* (15 min), *Standard* (60 min) |
| Pharmacy setup | Store *Main pharmacy*; vendor *City Pharma Distributors*; medicines such as *Paracetamol 500 mg* (GST 12%) |
| Diagnostics → Modalities | *X-ray room 1* |
| OT set-up | Theatre *Major OT*, anaesthesia type *General*, checklist item *Surgical site marked* (mandatory) |
| HR set-up | Shift *General* 09:00–17:00, leave type *Casual leave* 12 days, pay components *Basic pay*, *House rent allowance* |
| Payers | *Star Health Insurance* (insurer) |

Then as **store.keeper@demo.test** (or the owner): **Purchasing → Receive without PO** from City Pharma
Distributors, e.g. 200 tablets of Paracetamol, so the pharmacy has stock.

The demo doctor's clinic (every day 08:00–20:00) and online booking are already set.

## Morning – Outpatients

| # | Who | Real-world step | Where in the product |
|---|---|---|---|
| 1 | Patient (no login) | Ravi books a consultation from home | http://localhost:5175/demo-hospital → Demo Doctor → time → details → code from Mailpit → **Confirm booking** |
| 2 | receptionist@demo.test | Ravi arrives; the desk links the online booking to a patient record | **Appointments** → the booking → **Link patient** (register him: **Patients → Register patient**) → **Check in** → **Check in and issue token** |
| 3 | receptionist@demo.test | Meena walks in without an appointment | **Patients → Register patient**, then **Queue → Add walk-in** → visit type *OPD consultation* → **Issue token** |
| 4 | billing.executive@demo.test | Consultation fee before the doctor sees her | Visit → **Billing** → **Issue bill** → **Collect payment** → **Print receipt** |
| 5 | nurse@demo.test | Vitals before consultation | **My patients** (or the visit) → **Vitals → Record vitals** |
| 6 | doctor@demo.test | Consultation | **Queue → Call**, **My patients → Start** → **Consultation note → Write note → Sign**; **Diagnosis → Add diagnosis → Sign**; **Prescription → Write prescription → Sign** → **Print / PDF** or **Email to patient** |
| 7 | doctor@demo.test | Orders tests | **Investigations and procedures → Order** → *Complete blood count*, *X-ray chest PA* → **Place orders**, then **Complete visit** |

## Midday – Diagnostics and pharmacy

| # | Who | Real-world step | Where in the product |
|---|---|---|---|
| 8 | lab.technician@demo.test | Sample collected and tested | **Laboratory → Print labels → To receive → Receive → In the lab → Enter result → Submit for verification** |
| 9 | pathologist@demo.test | Report released (try a critical value) | **Laboratory → Verify and release** |
| 10 | doctor@demo.test | Sees the critical result | **My patients → Acknowledge critical result**; **Results → Print lab report** |
| 11 | radiology.technician@demo.test | X-ray done | **Radiology → Schedule → Book → Start exam** |
| 12 | radiologist@demo.test | X-ray reported | **Radiology → Report** → findings, impression → **Finalize report** |
| 13 | pharmacist@demo.test | Medicines handed over | **Stock → Dispense** → the prescription → **Dispense and bill** → **Collect payment**; try a **Return** and **Refund** |

## Afternoon – Admission, surgery and insurance

| # | Who | Real-world step | Where in the product |
|---|---|---|---|
| 14 | doctor@demo.test | Decides to admit Ravi | Visit → **Start consultation → Advise admission → Send to admission desk** |
| 15 | receptionist@demo.test | Admission with an advance | **Admissions** → **Receive deposit** → **Admit** (doctor, bed GW-1) |
| 16 | insurance.executive@demo.test | Cashless request to the insurer | **Insurance desk** → **Bill to a payer** → **New pre-authorization → Submit → Record decision** |
| 17 | nurse@demo.test | Ward care | **Receive in ward**; **Order medicine** (by the doctor) → **Ward supply → Issue medicines** (pharmacist) → record doses, **Record intake or output**, **Nursing note** |
| 18 | ot.coordinator@demo.test | Planned surgery | **Request surgery** (doctor) → **Book theatre** → **Start surgery** (checklist and consent first) → **Operation note** → **Issue from store** → **Complete and post charges** |
| 19 | nursing.supervisor@demo.test | Shift change | **Nursing station → Write handover** |

## Evening – Emergency, discharge and closing

| # | Who | Real-world step | Where in the product |
|---|---|---|---|
| 20 | receptionist@demo.test | Unknown road-accident patient | **Emergency → Register emergency patient** (tick *Unknown patient*) → **Triage** → **Assign bay** → **Assign doctor** → **Mark medico-legal** |
| 21 | doctor@demo.test | Emergency outcome | Emergency case → **Disposition** (admit, refer or discharge) |
| 22 | doctor@demo.test | Ravi is ready to go home | **Write discharge summary → Sign → Initiate discharge** |
| 23 | billing.executive@demo.test | Final bill and clearances | **Clearances** → **Issue bill** → **Pay from deposit** / payer share → **Collect payment → Complete discharge** |
| 24 | insurance.executive@demo.test | Claim | **Make claim → Submit claim → Record settlement** (with TDS and any deduction) |
| 25 | billing.executive@demo.test | Day-end cash | **Cash & deposits → Close the day**; **Finance reports → Download CSV** |
| 26 | medical.records.officer@demo.test | File completeness | **Medical records → Checklist** |

## Back office (any day)

| Who | Try |
|---|---|
| store.keeper / purchase.officer / inventory.manager | **Purchasing → New purchase order → Submit → Approve → Receive**; **Indents** from a ward; **Store transfers** |
| biomedical.engineer | **Assets → Add asset → Report a breakdown** |
| housekeeping.supervisor | Bed cleaning after discharge (**Bed board → Mark clean**) |
| hr.manager | **Employees → Add employee → Set pay**; **Rosters**; **Attendance → Import**; leave; payroll run and payslips (staff see them in **My HR**) |
| accountant | Accounting export (Tally XML or CSV) and bank payment files |
| owner / hospital.admin | **Analytics** (dashboard, comparison, CSV), **Report library**, **Scheduled reports**, **Settings** |
| privacy.officer | Sensitive records, break-glass access review, audit log |
| branch.admin / department.head | Same screens limited to their branch or department: check they see only that |

## Platform (SaaS) console – http://localhost:5174

| Who | Try |
|---|---|
| superadmin@demo.test | Set up the authenticator app at first sign-in; see the demo organization, its Enterprise subscription, plans and prices, platform settings |
| support@demo.test | Support access to an organization (the owner approves it from the staff app) |

Also try a new customer's journey: the sign-up page in the staff app (**Start free trial**) creates a second
organization on a 30-day trial.

## What to note while testing

For each step: did it work, was anything confusing, what is missing for your hospitals. Statutory forms (MLC,
death, LAMA, PCPNDT Form F), statutory payroll and Schedule X medicines are intentionally not built until their
open decisions are made ([IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md)).
