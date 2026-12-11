import type { Me } from '@hms/contracts';
import { covers, type ScopeChain } from '@hms/permissions';

/**
 * Frontend permission checks from /auth/me. They hide navigation and actions the user cannot use; the API
 * enforces every rule regardless (AC-09).
 */
export class Access {
  constructor(private readonly me: Me | null) {}

  /** Permission held at any scope. */
  has(permission: string): boolean {
    return (this.me?.permissions[permission]?.length ?? 0) > 0;
  }

  /** Permission held at a scope covering the target (downward coverage). */
  can(permission: string, target: ScopeChain): boolean {
    return (this.me?.permissions[permission] ?? []).some((ref) => covers(ref, target, false));
  }

  organizationWide(permission: string): boolean {
    return (this.me?.permissions[permission] ?? []).some((r) => r.type === 'organization');
  }

  get readOnly(): boolean {
    return this.me?.readOnly ?? false;
  }
}
