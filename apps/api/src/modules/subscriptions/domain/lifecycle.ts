import type { SubscriptionStatus } from '@hms/contracts';

const DAY = 86_400_000;

export interface StatusInputs {
  status: SubscriptionStatus;
  isTrial: boolean;
  trialEndsAt: Date | null;
  statusChangedAt: Date;
  cancelledAt: Date | null;
  /** Due date of the oldest unpaid (issued) invoice, if any. */
  oldestUnpaidDueAt: Date | null;
  graceDays: number;
  restrictedDays: number;
  exitReadOnlyDays: number;
}

/**
 * Status a subscription should have at `now` (SR-06, SR-07, SR-09). Period renewal and pending downgrades are
 * applied by the lifecycle service before this evaluation.
 */
export function evaluateStatus(s: StatusInputs, now: Date): { status: SubscriptionStatus; since: Date } {
  const at = (ms: number) => new Date(ms);
  if (s.status === 'archived') return { status: 'archived', since: s.statusChangedAt };
  if (s.status === 'cancelled') {
    const end = (s.cancelledAt ?? s.statusChangedAt).getTime() + s.exitReadOnlyDays * DAY;
    return now.getTime() >= end
      ? { status: 'archived', since: at(end) }
      : { status: 'cancelled', since: s.statusChangedAt };
  }
  if (s.isTrial) {
    if (!s.trialEndsAt || now < s.trialEndsAt) return { status: 'trialing', since: s.statusChangedAt };
    const suspendAt = s.trialEndsAt.getTime() + s.restrictedDays * DAY;
    return now.getTime() >= suspendAt
      ? { status: 'suspended', since: at(suspendAt) }
      : { status: 'expired', since: s.trialEndsAt };
  }
  if (!s.oldestUnpaidDueAt || now <= s.oldestUnpaidDueAt)
    return { status: 'active', since: s.statusChangedAt };
  const due = s.oldestUnpaidDueAt.getTime();
  const restrictAt = due + s.graceDays * DAY;
  const suspendAt = restrictAt + s.restrictedDays * DAY;
  if (now.getTime() >= suspendAt) return { status: 'suspended', since: at(suspendAt) };
  if (now.getTime() >= restrictAt) return { status: 'restricted', since: at(restrictAt) };
  return { status: 'past_due', since: at(due) };
}

/** When a read-only state ends without action (for display). */
export function readOnlyUntil(s: StatusInputs, status: SubscriptionStatus): Date | null {
  if (status === 'cancelled')
    return new Date((s.cancelledAt ?? s.statusChangedAt).getTime() + s.exitReadOnlyDays * DAY);
  if (status === 'expired' && s.trialEndsAt)
    return new Date(s.trialEndsAt.getTime() + s.restrictedDays * DAY);
  if (status === 'restricted' && s.oldestUnpaidDueAt)
    return new Date(s.oldestUnpaidDueAt.getTime() + (s.graceDays + s.restrictedDays) * DAY);
  return null;
}
