import { covers, ScopeChain, ScopeRef } from '../scopes/scopes';

/**
 * The permissions of the current principal, each with the scopes where it is held (ROLE_PERMISSION_MATRIX.md §1).
 * Built by the permission resolver and cached; immutable.
 */
export class AccessSnapshot {
  constructor(
    private readonly grants: ReadonlyMap<string, readonly ScopeRef[]>,
    readonly readOnly = false,
  ) {}

  static empty(): AccessSnapshot {
    return new AccessSnapshot(new Map());
  }

  /** Held at any scope. */
  has(permission: string): boolean {
    return (this.grants.get(permission)?.length ?? 0) > 0;
  }

  /** Held at a scope covering the target. */
  covers(permission: string, target: ScopeChain): boolean {
    const view = permission.endsWith(':view');
    return (this.grants.get(permission) ?? []).some((ref) => covers(ref, target, view));
  }

  /** Held at the target or a scope above it, without the reach of view permissions to the ancestors of their scope. */
  coversWithin(permission: string, target: ScopeChain): boolean {
    return (this.grants.get(permission) ?? []).some((ref) => covers(ref, target, false));
  }

  /** Held at organization scope (everywhere in the tenant). */
  isOrganizationWide(permission: string): boolean {
    return (this.grants.get(permission) ?? []).some((r) => r.type === 'organization');
  }

  refs(permission: string): readonly ScopeRef[] {
    return this.grants.get(permission) ?? [];
  }

  permissions(): string[] {
    return [...this.grants.keys()].filter((p) => this.has(p));
  }

  toJSON(): Record<string, { type: string; id: string }[]> {
    const out: Record<string, { type: string; id: string }[]> = {};
    for (const [p, refs] of this.grants)
      if (refs.length) out[p] = refs.map((r) => ({ type: r.type, id: r.id }));
    return out;
  }

  /** Serialization for the cache. */
  serialize(): string {
    return JSON.stringify({ readOnly: this.readOnly, grants: [...this.grants] });
  }

  static deserialize(raw: string): AccessSnapshot {
    const parsed = JSON.parse(raw) as { readOnly: boolean; grants: [string, ScopeRef[]][] };
    return new AccessSnapshot(new Map(parsed.grants), parsed.readOnly);
  }
}
