import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { RoleTemplateSyncJob } from '../../src/modules/access';
import { AppointmentJobs } from '../../src/modules/appointments';
import { OpdJobs } from '../../src/modules/opd';
import { OutboxRelay } from '../../src/platform/events';
import { MaintenanceJobs } from '../../src/platform/jobs/maintenance';
import { NotificationJobs } from '../../src/platform/notifications';
import { WorkerModule } from '../../src/worker.module';
import { createTestApp, registerTenant, withAdmin } from '../helpers/app';
import { testEnv } from '../helpers/env';

describe('worker process', () => {
  it('its module wiring resolves and its start-up jobs run', async () => {
    const t = await createTestApp();
    const tenant = await registerTenant(t);
    // Simulate a template change reaching an existing tenant: remove one permission from a system role.
    await withAdmin((c) =>
      c.query(
        `DELETE FROM app.role_permissions rp USING app.roles r
         WHERE rp.role_id = r.id AND r.tenant_id = $1 AND r.key = 'branch_admin' AND rp.permission = 'branch:edit'`,
        [tenant.id],
      ),
    );
    const worker = await Test.createTestingModule({ imports: [WorkerModule.forRoot(testEnv())] }).compile();
    try {
      expect(worker.get(OutboxRelay)).toBeDefined();
      expect(worker.get(MaintenanceJobs)).toBeDefined();
      expect(worker.get(NotificationJobs)).toBeDefined();
      expect(await worker.get(AppointmentJobs).markNoShows(new Date(0))).toBe(0);
      expect(typeof (await worker.get(OpdJobs).closeUnseen())).toBe('number');
      expect(await worker.get(RoleTemplateSyncJob).run()).toBeGreaterThan(0);
      const restored = await withAdmin((c) =>
        c.query(
          `SELECT 1 FROM app.role_permissions rp JOIN app.roles r ON r.id = rp.role_id
           WHERE r.tenant_id = $1 AND r.key = 'branch_admin' AND rp.permission = 'branch:edit'`,
          [tenant.id],
        ),
      );
      expect(restored.rowCount).toBe(1);
    } finally {
      await worker.close();
      await t.close();
    }
  });
});
