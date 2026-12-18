import type { Me } from '@hms/contracts';
import { covers, type ScopeChain } from '@hms/permissions';

/** Mirrors the API's RealmGuard: in these states only reads and the subscription screens accept changes. */
const READ_ONLY_STATES = ['expired', 'restricted', 'suspended', 'cancelled', 'archived'];
/**
 * Finishing tests already in the laboratory or radiology (Phase 12) and settling money already owed (Phase 13A:
 * payments, credit notes, refunds, day-end closing) stay possible, as do customer returns and blocking batches
 * (Phase 13B; pages hide sales, dispensing and adjustments themselves); the API checks each action.
 */
const ALLOWED_WHEN_READ_ONLY = [
  'subscription:manage',
  'payment:collect',
  'bill:cancel',
  'credit_note:issue',
  'refund:pay',
  'billing:close_day',
  'lab:process',
  'lab_result:verify',
  'radiology:perform',
  'radiology_report:write',
  'pharmacy:dispense',
  'stock:adjust',
  // Phase 14: care of patients already admitted continues; new admissions and set-up do not.
  'admission:manage',
  'bed:housekeeping',
  'discharge:initiate',
  'discharge:allow_due',
  'medication_order:write',
  'mar:record',
  'nursing:chart',
  'ward_supply:issue',
  // Phase 14C: the emergency department is never stopped (ER-01); medical-records work continues.
  'emergency:register',
  'triage:record',
  'emergency:dispose',
  'mlc:record',
  'mrd:manage',
  'record:release',
  'preauth:manage',
  'claim:manage',
  'claim:settle',
  // Phase 15B: surgeries go on in a read-only subscription; OT set-up does not.
  'surgery:request',
  'ot:schedule',
  'ot:record',
  'ot_supply:issue',
  // Phase 15C: stock keeps moving inside the hospital; breakdowns, cleaning and ambulance runs continue.
  'indent:create',
  'indent:issue',
  'stock:transfer',
  'asset:report',
  'housekeeping:manage',
  'ambulance:manage',
  // Phase 15D: staff self-service, rosters, attendance and leave continue; the employee master, HR set-up and
  // payroll do not.
  'hr:self',
  'roster:manage',
  'attendance:manage',
  'leave:approve',
];

/**
 * Frontend permission checks from /auth/me. They hide navigation and actions the user cannot use; the API
 * enforces every rule regardless (AC-09).
 */
export class Access {
  constructor(private readonly me: Me | null) {}

  /** Permission held at any scope. */
  has(permission: string): boolean {
    return this.usable(permission) && (this.me?.permissions[permission]?.length ?? 0) > 0;
  }

  /** Permission held at a scope covering the target (downward coverage). */
  can(permission: string, target: ScopeChain): boolean {
    return (
      this.usable(permission) &&
      (this.me?.permissions[permission] ?? []).some((ref) => covers(ref, target, false))
    );
  }

  organizationWide(permission: string): boolean {
    return (
      this.usable(permission) &&
      (this.me?.permissions[permission] ?? []).some((r) => r.type === 'organization')
    );
  }

  get readOnly(): boolean {
    return this.me?.readOnly ?? false;
  }

  /** The subscription is in a read-only state (expired, unpaid, suspended or cancelled). */
  get subscriptionReadOnly(): boolean {
    return READ_ONLY_STATES.includes(this.me?.subscriptionStatus ?? '');
  }

  private usable(permission: string): boolean {
    return (
      !this.subscriptionReadOnly ||
      permission.endsWith(':view') ||
      ALLOWED_WHEN_READ_ONLY.includes(permission)
    );
  }
}
