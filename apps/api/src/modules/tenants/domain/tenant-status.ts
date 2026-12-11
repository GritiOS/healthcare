import type { TenantStatus } from '@hms/contracts';
import { Errors } from '../../../platform/http';

export type TenantStatusAction = 'suspend' | 'reactivate' | 'deactivate';

const TRANSITIONS: Record<TenantStatusAction, { from: TenantStatus[]; to: TenantStatus }> = {
  suspend: { from: ['active'], to: 'suspended' },
  reactivate: { from: ['suspended', 'deactivated'], to: 'active' },
  deactivate: { from: ['active', 'suspended'], to: 'deactivated' },
};

/** BR-03 tenant status state machine. */
export function nextTenantStatus(current: TenantStatus, action: TenantStatusAction): TenantStatus {
  const t = TRANSITIONS[action];
  if (!t.from.includes(current)) {
    throw Errors.invalidTransition(
      `A ${current} tenant cannot be ${action === 'reactivate' ? 'reactivated' : `${action}ed`}.`,
    );
  }
  return t.to;
}
