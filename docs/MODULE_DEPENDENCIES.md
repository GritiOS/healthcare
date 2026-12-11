# Module Dependencies

Phase 01 · Status: **PROPOSED** · Last updated: 2026-12-11

## 1. Layered dependency map

Dependencies point **downwards only**. A module may depend on modules in lower layers, never on higher layers
and never in a cycle. Upward communication happens through **domain events**.

```mermaid
flowchart TB
    subgraph L0["Layer 0 · Platform core (shared services)"]
        TEN[Tenancy] --- IDN[Identity] --- AUTHZ[Authorization] --- ENT[Entitlements & Usage]
        AUD[Audit] --- CFG[Config & Policies] --- NUM[Numbering] --- EVT[Events / Outbox]
        DOC[Documents & Consent] --- NOTI[Notifications] --- MD[Master Data & Terminology]
    end
    subgraph L1["Layer 1 · Foundation"]
        ORG[B Organization] --> USR[C Users & Access]
        PAT[D Patient]
    end
    subgraph L2["Layer 2 · Scheduling & encounters"]
        SCH[Scheduling service] --> APT[E Appointments]
        ENC[Encounter core + Queue - F OPD]
    end
    subgraph L3["Layer 3 · Clinical"]
        ASM[G Assessment] 
        DX[I Diagnosis]
        ORD[Order service]
        RX[J Prescription]
        EMR[H EMR - read model]
    end
    subgraph L4["Layer 4 · Departmental & financial"]
        LAB[K Lab] 
        RAD[L Radiology]
        STK[Stock core] --> PHA[M Pharmacy]
        CHG[Charge service] --> BIL[N Billing]
        BIL --> INS[O Insurance]
        BIL --> REV[AG Revenue share]
    end
    subgraph L5["Layer 5 · Inpatient & specialty"]
        BED[R Ward & Bed] --> IPD[P IPD]
        IPD --> NUR[Q Nursing]
        IPD --> OT[S OT]
        ER[AC Emergency]
        MRD[AF MRD]
    end
    subgraph L6["Layer 6 · Enterprise & engagement"]
        INV[T Inventory & Purchase]
        HR[U HR & Payroll]
        POR[V Portal]
        TEL[W Telemedicine]
        ABDM[AE ABDM]
        RPT[Y Reports & Analytics]
        INT[Z Integrations & API]
    end
    L0 --> L1 --> L2 --> L3 --> L4 --> L5 --> L6
```

Note: Layer 6 modules depend on lower layers; they are grouped by delivery timing, not importance.

## 2. Core clinical chain

```mermaid
flowchart TB
    P[Patient Management] --> A[Appointment Management]
    P --> E[Encounter / Visit]
    A --> E
    E --> CA[Clinical Assessment]
    CA --> DX[Diagnosis]
    DX --> INV[Investigation - Order service]
    DX --> RX[Prescription]
    INV --> LAB[Lab / Radiology results]
    RX --> PH[Pharmacy dispensing]
    E --> CH[Charge service]
    INV --> CH
    PH --> CH
    CH --> BL[Billing & Payments]
    BL --> VC[Encounter completion]
    LAB -. result events .-> CA
```

## 3. Dependency table

| Module | Hard dependencies | Soft dependencies (optional, degrade gracefully) | Publishes events (examples) |
|---|---|---|---|
| A SaaS Admin | Core, B (provisioning interface) | X, payment gateway | `tenant.registered`, `tenant.status_changed`, `subscription.changed` |
| B Organization | Core (entitlements, audit, outbox, settings) | AE (HFR) | `organization.updated`, `hospital.*`, `branch.*` |
| C Users & Access | Core (scopes via `ScopeResolver`, settings), B (indirectly through scopes) | U, AE (HPR) | `user.invited`, `user.activated`, `user.suspended`, `role.*`, `support_access.*` |
| D Patient | Core, B | AE, AB | `patient.registered`, `patient.merged` |
| E Appointments | D, C, Scheduling | N, X, V, W | `appointment.booked/cancelled/checked_in` |
| F OPD / Encounter core | D, B, C | E, N | `encounter.arrived/started/finished` |
| G Assessment | Encounter, MD (templates) | H | `clinical_document.finalized` |
| H EMR (read model) | D, Encounter, G, I, J | K, L, M, P, AE | — (consumer) |
| I Diagnosis | Encounter, MD (ICD-10) | O, Y | `diagnosis.recorded` |
| J Prescription | Encounter, C, MD (drugs) | M, Q, X | `prescription.signed` |
| Order service | Encounter, MD | Charge service | `order.placed/cancelled` |
| K Lab | Order service, D, MD | Charge service, devices, X | `result.verified`, `result.critical` |
| L Radiology | Order service, Scheduling | Charge service, PACS | `report.finalized` |
| Stock core | MD (items), B (stores) | — | `stock.changed`, `stock.below_reorder` |
| M Pharmacy | Stock core, MD | J, Charge service, T | `dispense.completed` |
| Charge service | D, B, MD (services/tariffs) | — | `charge.posted/reversed` |
| N Billing | Charge service, Numbering | O, payment gateway, AG | `invoice.finalized`, `payment.received` |
| O Insurance | N, D | P, AB, I | `preauth.updated`, `claim.settled` |
| AG Revenue share | N, C | — | `payout.calculated` |
| R Ward & Bed | B | Charge service | `bed.status_changed` |
| P IPD | Encounter, R, N | K, L, M, O, Q, S, AB | `admission.created`, `patient.discharged` |
| Q Nursing | P, R | J, M, U | `medication.administered` |
| S OT | P, Scheduling | Stock core, Charge service, AB | `surgery.completed` |
| AC Emergency | D, Encounter, Order service | P, R, N | `er.disposition` |
| AF MRD | P, H, AD | — | `record.deficiency` |
| T Inventory | Stock core, B, MD | M, S, accounting export | `po.approved`, `grn.posted` |
| U HR & Payroll | C, B | Q, Y | `attendance.recorded` |
| V Portal | D, E, Identity (patient realm) | N, H, W, AE | — |
| W Telemedicine | E, Encounter, J | V, N, video provider | `teleconsult.ended` |
| X Notifications | Core | Provider integrations | `message.delivered/failed` |
| Y Reports | Read access to all | — | — |
| Z Integrations | Core | All (as event consumer) | Webhooks out |
| AE ABDM | D, B, C, H, FHIR mapping | — | `abdm.link/consent` events |

## 4. Shared services (single implementation, used by many modules)

| Shared service | Used by | Responsibility | Prevents |
|---|---|---|---|
| Tenancy context | All | Resolve tenant/branch, set DB context | Per-module tenant logic |
| Authorization | All | Permission, scope and record-policy checks; permissions supplied by module C through the `PermissionResolver` interface; coverage rule shared with the web apps (`@hms/permissions`) | Ad-hoc role checks in modules |
| Entitlements & Usage | All | Module/feature/limit checks and counters | Plan names hard-coded in modules |
| Audit | All | Append-only audit and access log | Module-specific audit tables |
| Numbering | D, N, K, M, P, T… | Document numbers per scope and format | Duplicate/colliding sequences |
| Config & Policies | All | Settings and workflow policies with inheritance; scope ancestry supplied by module B through the `ScopeResolver` interface (dependency inversion) | Hidden per-module settings |
| Master Data & Terminology | G, I, J, K, L, M, N, T | Codes, catalogues, templates, versions | Separate masters per module |
| Documents & Consent | D, G, K, L, P, S, O, AB | Storage, PDF rendering, consent capture | Files stored ad hoc |
| Notifications | All | Channel delivery, templates, quotas | Direct SMS/email calls |
| **Encounter core** | F, P, AC, W | One episode-of-care model | Separate visit/admission/ER-case tables |
| **Order service** | G, K, L, P, AC, S | Order lifecycle and routing | Separate lab/radiology ordering logic |
| **Charge service** | E, F, K, L, M, P, R, S, AC | Price lookup and charge posting to patient account | Department-specific billing |
| **Scheduling service** | E, L, S, W, U (rosters) | Calendars, slots, conflicts, capacity | Multiple slot engines |
| **Stock core** | M, T, S, Q (ward stock) | Ledger of stock movements, batches, balances | Pharmacy stock separate from inventory |
| Template engine | G, P (discharge), K/L (report layouts), prints | Form and print templates | Hard-coded forms |
| Events / Outbox | All | Reliable domain events | Lost side effects, tight coupling |

## 5. Duplicate-functionality guards

| Risk | Rule |
|---|---|
| Two patient records for same person across modules | Only D creates patients; others reference `patient_id` |
| Staff records in both C and U | U extends `staff_profile`; never creates a separate person |
| Lab and radiology each with order screens | One ordering UI from Order service; departmental worklists differ |
| Pharmacy keeps its own stock quantity | Forbidden; quantities only from Stock core ledger |
| Modules creating invoices | Forbidden; modules post charges, Billing creates invoices |
| ER, IPD and OPD clinical notes in different structures | All use Clinical document + template engine |
| Each module sending SMS | Forbidden; publish event or call Notifications |
| Each module storing files | Forbidden; use Documents service |
| Reports querying write tables ad hoc | Reports use read replica and documented report views |

## 6. Implementation ordering implied by dependencies

1. Platform core (L0) → 2. Organization, Users, Patient (L1) → 3. Scheduling, Appointments, Encounter/OPD (L2)
→ 4. Assessment, Diagnosis, Order service, Prescription, EMR (L3) → 5. Charge service and Billing (L4) →
6. Lab, Stock core + Pharmacy, Radiology, Insurance (L4) → 7. Ward & Bed, IPD, Nursing, ER, MRD (L5) →
8. Inventory, OT, HR, Portal, Telemedicine, ABDM, Analytics, API (L6).

The detailed sequence is in [DEVELOPMENT_ROADMAP.md](DEVELOPMENT_ROADMAP.md).
