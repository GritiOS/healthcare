import { Module } from '@nestjs/common';
import { SettingsModule } from '../../platform/settings';
import { DashboardController, ReportSchedulesController } from './api/controllers';
import { AnalyticsJobs } from './application/analytics-jobs';
import { AnalyticsService } from './application/analytics.service';
import { ReportSchedulesService } from './application/report-schedules.service';

/**
 * Analytics (Phase 16A): the management dashboard of an organization, hospital or branch computed from the records
 * of earlier phases (aggregates only, R16-10) and scheduled email reports of it.
 */
@Module({
  imports: [SettingsModule],
  controllers: [DashboardController, ReportSchedulesController],
  providers: [AnalyticsService, ReportSchedulesService, AnalyticsJobs],
  exports: [AnalyticsJobs],
})
export class AnalyticsModule {}
