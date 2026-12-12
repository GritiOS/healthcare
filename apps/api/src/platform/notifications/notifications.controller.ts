import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { notificationListQuerySchema, notificationListSchema } from '@hms/contracts';
import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { TenantApi } from '../auth/realm';
import { AccessService } from '../authorization/access.service';
import { RequirePermission } from '../authorization/permission';
import { RequestContextStore } from '../context/request-context';
import { DatabaseService } from '../database/database.service';
import { Cursor, page } from '../http/pagination';
import { ApiContract, ZQuery } from '../http/zod';
import { notifications } from './schema';

/** Masks an address for the delivery log: r***@example.com. */
const mask = (v: string) => {
  const at = v.indexOf('@');
  return at > 0 ? `${v[0]}***${v.slice(at)}` : `${v.slice(0, 3)}***${v.slice(-4)}`;
};

/** Message delivery log for administrators (no message bodies are stored). */
@ApiTags('Notifications')
@TenantApi()
@Controller('api/v1/notifications')
export class NotificationsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly access: AccessService,
  ) {}

  @Get()
  @RequirePermission('notification:view')
  @ApiContract({
    summary: 'Delivery log, newest first',
    query: notificationListQuerySchema,
    response: notificationListSchema,
  })
  list(@ZQuery(notificationListQuerySchema) q: z.infer<typeof notificationListQuerySchema>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, async (db) => {
      const filter = await this.access.listFilter(db, 'notification:view');
      const after = Cursor.decode(q.cursor);
      const rows = await db
        .select()
        .from(notifications)
        .where(
          and(
            q.status ? eq(notifications.status, q.status) : undefined,
            filter.all
              ? undefined
              : filter.branchIds.size
                ? inArray(notifications.branchId, [...filter.branchIds])
                : sql`false`,
            after ? lt(notifications.id, after) : undefined,
          ),
        )
        .orderBy(desc(notifications.id))
        .limit(q.limit + 1);
      const p = page(rows, q.limit);
      return {
        data: p.data.map((n) => ({
          id: n.id,
          channel: n.channel,
          template: n.template,
          recipient: mask(n.recipient),
          resourceType: n.resourceType,
          resourceId: n.resourceId,
          scheduledFor: n.scheduledFor.toISOString(),
          status: n.status,
          skipReason: n.skipReason,
          attempts: n.attempts,
          lastError: n.lastError,
          sentAt: n.sentAt?.toISOString() ?? null,
          createdAt: n.createdAt.toISOString(),
        })),
        page: p.page,
      };
    });
  }
}
