import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  dashboardQuerySchema,
  dashboardSchema,
  reportScheduleInputSchema,
  reportScheduleListSchema,
  reportScheduleSchema,
  reportSendListSchema,
  reportSendSchema,
  updateReportScheduleSchema,
} from '@hms/contracts';
import type { Response } from 'express';
import { z } from 'zod';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { ApiContract, IfMatchVersion, ZBody, ZQuery } from '../../../platform/http';
import { AnalyticsService } from '../application/analytics.service';
import { ReportSchedulesService } from '../application/report-schedules.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });
type In<T extends z.ZodType> = z.infer<T>;

/** Runs in a tenant transaction after checking the analytics entitlement (R16-11). */
abstract class AnalyticsController {
  constructor(
    protected readonly db: DatabaseService,
    protected readonly entitlements: EntitlementService,
  ) {}
  protected tx<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, async (db) => {
      await this.entitlements.assertFeature(db, tenantId, 'module.analytics');
      return fn(db, tenantId);
    });
  }
}

@ApiTags('Analytics')
@TenantApi()
@Controller('api/v1/analytics')
export class DashboardController extends AnalyticsController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly analytics: AnalyticsService,
  ) {
    super(db, entitlements);
  }

  @Get('dashboard')
  @RequirePermission('analytics:view')
  @ApiContract({
    summary:
      'Management dashboard of the organization, a hospital or a branch (R16-1 to R16-7); format=csv downloads it',
    query: dashboardQuerySchema,
    response: dashboardSchema,
  })
  async dashboard(
    @ZQuery(dashboardQuerySchema) q: In<typeof dashboardQuerySchema>,
    @Res({ passthrough: true }) res: Response,
  ) {
    const dashboard = await this.tx((db, t) => this.analytics.dashboard(db, t, q));
    if (q.format !== 'csv') return dashboard;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="dashboard-${q.from}-${q.to}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(Buffer.from(`\ufeff${this.analytics.toCsv(dashboard)}`, 'utf8'));
  }
}

@ApiTags('Analytics')
@TenantApi()
@Controller('api/v1/report-schedules')
export class ReportSchedulesController extends AnalyticsController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly schedules: ReportSchedulesService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('report_schedule:manage')
  @ApiContract({ summary: 'Scheduled email reports (R16-9)', response: reportScheduleListSchema })
  list() {
    return this.tx((db, t) => this.schedules.list(db, t));
  }

  @Post()
  @RequirePermission('report_schedule:manage')
  @ApiContract({
    summary: 'Schedule the dashboard of a scope by email (daily, weekly on Monday, monthly on the 1st)',
    body: reportScheduleInputSchema,
    response: reportScheduleSchema,
    status: 201,
  })
  create(@ZBody(reportScheduleInputSchema) body: In<typeof reportScheduleInputSchema>) {
    return this.tx((db, t) => this.schedules.create(db, t, body));
  }

  @Patch(':id')
  @RequirePermission('report_schedule:manage')
  @ApiContract({
    summary: 'Change, pause or resume a scheduled report',
    body: updateReportScheduleSchema,
    response: reportScheduleSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateReportScheduleSchema) body: In<typeof updateReportScheduleSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.schedules.update(db, t, id, version, body));
  }

  @Post(':id/send')
  @HttpCode(200)
  @RequirePermission('report_schedule:manage')
  @ApiContract({ summary: 'Send the last whole period now (a test send)', response: reportSendSchema })
  send(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.schedules.sendNow(db, t, id));
  }

  @Get(':id/sends')
  @RequirePermission('report_schedule:manage')
  @ApiContract({ summary: 'Reports sent for a schedule (latest 50)', response: reportSendListSchema })
  sends(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.schedules.sends(db, t, id));
  }
}
