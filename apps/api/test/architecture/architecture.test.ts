import { join } from 'node:path';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DiscoveryModule, DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { AppModule } from '../../src/app.module';
import { testEnv } from '../helpers/env';
import { cruise, IReporterOutput } from 'dependency-cruiser';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_REALM } from '../../src/platform/auth';
import { REQUIRED_PERMISSION } from '../../src/platform/authorization';
import { IS_PUBLIC } from '../../src/platform/http';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const rules = require('../../.dependency-cruiser.cjs');

const root = join(__dirname, '..', '..');

async function violations(paths: string[], baseDir: string) {
  const result = (await cruise(paths, {
    ...rules.options,
    validate: true,
    ruleSet: { forbidden: rules.forbidden },
    baseDir,
  })) as IReporterOutput;
  if (typeof result.output === 'string') throw new Error('unexpected output');
  return result.output.summary.violations.map((v) => `${v.rule.name}: ${v.from} → ${v.to}`);
}

describe('AC-06 module boundaries (spike S-03)', () => {
  it('the source tree has no boundary violations', async () => {
    expect(await violations(['src'], root)).toEqual([]);
  });

  it('detects deliberate violations', async () => {
    const found = await violations(['src'], join(root, 'test', 'fixtures', 'boundary'));
    expect(found.some((v) => v.startsWith('modules-only-through-public-index'))).toBe(true);
    expect(found.some((v) => v.startsWith('platform-must-not-import-modules'))).toBe(true);
  });
});

describe('every endpoint declares realm and permission (fail-closed authorization)', () => {
  let t: { app: TestingModule };
  beforeAll(async () => {
    const app = await Test.createTestingModule({
      imports: [AppModule.forRoot(testEnv()), DiscoveryModule],
    }).compile();
    t = { app };
  });
  afterAll(() => t.app.close());

  it('has @RequirePermission and an API realm unless @Public', () => {
    const discovery = t.app.get(DiscoveryService);
    const scanner = t.app.get(MetadataScanner);
    const reflector = t.app.get(Reflector);
    const missing: string[] = [];
    let routes = 0;
    for (const wrapper of discovery.getControllers()) {
      const instance = wrapper.instance as object | undefined;
      if (!instance) continue;
      const cls = instance.constructor;
      const proto = Object.getPrototypeOf(instance);
      for (const name of scanner.getAllMethodNames(proto)) {
        const handler = proto[name];
        if (reflector.get(PATH_METADATA, handler) === undefined) continue;
        routes += 1;
        const method = RequestMethod[reflector.get(METHOD_METADATA, handler) as number];
        if (reflector.getAllAndOverride(IS_PUBLIC, [handler, cls])) continue;
        const realm = reflector.getAllAndOverride(API_REALM, [handler, cls]);
        if (!realm) missing.push(`${cls.name}.${name} has no realm`);
        // Own-account endpoints (identity realm) need authentication only.
        if (realm !== 'identity' && !reflector.get(REQUIRED_PERMISSION, handler))
          missing.push(`${cls.name}.${name} (${method}) has no permission`);
      }
    }
    expect(routes).toBeGreaterThan(20);
    expect(missing).toEqual([]);
  });
});
