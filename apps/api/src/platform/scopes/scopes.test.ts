import { describe, expect, it } from 'vitest';
import { covers, ScopeRef } from './scopes';

const org = { organizationId: 'O' };
const h1 = { ...org, hospitalId: 'H1' };
const b1 = { ...h1, branchId: 'B1' };
const d1 = { ...b1, departmentId: 'D1' };
const b2 = { ...h1, branchId: 'B2' };
const h2b3 = { ...org, hospitalId: 'H2', branchId: 'B3' };

const at = (type: ScopeRef['type'], id: string, chain: ScopeRef['chain']): ScopeRef => ({ type, id, chain });

describe('scope coverage', () => {
  it('organization covers everything', () => {
    for (const t of [org, h1, b1, d1, h2b3])
      expect(covers(at('organization', 'O', org), t, false)).toBe(true);
  });
  it('a hospital covers its branches and departments, not other hospitals', () => {
    const ref = at('hospital', 'H1', h1);
    expect(covers(ref, b1, false)).toBe(true);
    expect(covers(ref, d1, false)).toBe(true);
    expect(covers(ref, h2b3, false)).toBe(false);
    expect(covers(ref, org, false)).toBe(false);
  });
  it('a branch covers its departments but not sibling branches', () => {
    const ref = at('branch', 'B1', b1);
    expect(covers(ref, d1, false)).toBe(true);
    expect(covers(ref, b2, false)).toBe(false);
  });
  it('view permissions also cover ancestors for read context, never siblings', () => {
    const ref = at('department', 'D1', d1);
    expect(covers(ref, b1, true)).toBe(true);
    expect(covers(ref, h1, true)).toBe(true);
    expect(covers(ref, org, true)).toBe(true);
    expect(covers(ref, b2, true)).toBe(false);
    expect(covers(ref, b1, false)).toBe(false);
  });
});
