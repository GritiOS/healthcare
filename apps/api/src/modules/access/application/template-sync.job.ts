import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../../../platform/database';
import { RolesService } from './roles.service';

/**
 * Re-applies the product's role templates to every tenant's system roles. Runs at worker start-up, so a release
 * that adds permissions to a template reaches existing tenants without a manual step.
 */
@Injectable()
export class RoleTemplateSyncJob {
  private readonly logger = new Logger(RoleTemplateSyncJob.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly roles: RolesService,
  ) {}

  async run(): Promise<number> {
    const tenants = await this.db.platformTransaction(async (db) =>
      (await db.execute<{ id: string }>(sql`SELECT id FROM platform.tenants ORDER BY id`)).rows.map(
        (r) => r.id,
      ),
    );
    for (const id of tenants) await this.db.platformTransaction((db) => this.roles.syncTemplates(db, id), id);
    this.logger.log({ tenants: tenants.length }, 'Role templates synchronized');
    return tenants.length;
  }
}
