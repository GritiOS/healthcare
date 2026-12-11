import type { SettingDefinition, SettingScopeType } from '@hms/contracts';
import type { ScopeChain } from '../scopes/scopes';

export interface OverrideRow {
  key: string;
  scopeType: SettingScopeType;
  scopeId: string;
  value: unknown;
  version: number;
}

export interface EffectiveSetting {
  key: string;
  value: unknown;
  source: 'default' | SettingScopeType;
  sourceScopeId: string | null;
  /** Version of the override stored at exactly the requested scope (for If-Match), or null. */
  overrideVersion: number | null;
}

const ORDER: SettingScopeType[] = ['branch', 'hospital', 'organization'];

/** Effective values: most specific allowed override wins (branch → hospital → organization → default). */
export function resolveEffective(
  definitions: readonly SettingDefinition[],
  overrides: OverrideRow[],
  chain: ScopeChain,
  requested: { scopeType: SettingScopeType; scopeId: string },
): EffectiveSetting[] {
  const chainIds: Record<SettingScopeType, string | undefined> = {
    organization: chain.organizationId,
    hospital: chain.hospitalId,
    branch: chain.branchId,
  };
  return definitions.map((def) => {
    const exact = overrides.find(
      (o) => o.key === def.key && o.scopeType === requested.scopeType && o.scopeId === requested.scopeId,
    );
    for (const scope of ORDER) {
      const id = chainIds[scope];
      if (!id || !def.scopes.includes(scope)) continue;
      const hit = overrides.find((o) => o.key === def.key && o.scopeType === scope && o.scopeId === id);
      if (hit) {
        return {
          key: def.key,
          value: hit.value,
          source: scope,
          sourceScopeId: id,
          overrideVersion: exact?.version ?? null,
        };
      }
    }
    return {
      key: def.key,
      value: def.defaultValue,
      source: 'default',
      sourceScopeId: null,
      overrideVersion: null,
    };
  });
}
