import { Module, OnModuleInit } from '@nestjs/common';
import { and, count, gte, ne, sql } from 'drizzle-orm';
import { SettingsModule } from '../../platform/settings';
import { UsageRegistry } from '../../platform/usage';
import { AppointmentsModule, VisitHooks } from '../appointments';
import { BillingModule } from '../billing';
import { ClinicalModule } from '../clinical';
import { OrdersModule } from '../orders';
import { PatientLinkRegistry, PatientsModule } from '../patients';
import { QueueDisplayController, VisitsController } from './api/controllers';
import { EncountersService } from './application/encounters.service';
import { OpdJobs } from './application/jobs';
import { OpdSource } from './application/opd-source';
import { QueueDisplayService } from './application/queue-display.service';
import { encounters } from './infrastructure/schema';

/** OPD (Phase 09): visits (Encounter core), doctor worklist, consultation flow, display board, visit billing. */
@Module({
  imports: [SettingsModule, PatientsModule, AppointmentsModule, BillingModule, ClinicalModule, OrdersModule],
  controllers: [VisitsController, QueueDisplayController],
  providers: [OpdSource, EncountersService, QueueDisplayService, OpdJobs],
  exports: [EncountersService, OpdJobs],
})
export class OpdModule implements OnModuleInit {
  constructor(
    private readonly links: PatientLinkRegistry,
    private readonly hooks: VisitHooks,
    private readonly encounters: EncountersService,
    private readonly usage: UsageRegistry,
  ) {}

  onModuleInit(): void {
    // Merges move visits with the patient (PT-09).
    this.links.register('encounters', { timelineResourceType: 'encounter' });
    // Check-in and walk-in open a visit (scope 2).
    this.hooks.register({
      open: (db, tenantId, r) => this.encounters.openForToken(db, tenantId, r),
      isOpen: (db, id) => this.encounters.isOpen(db, id),
    });
    // Monthly patient visits (D-12): visits opened this calendar month (UTC, like the other monthly counters);
    // visits marked entered in error and emergency visits do not count. Soft limit: counted and shown, never blocks a visit.
    this.usage.registerGauge('monthly_visits', async (db) =>
      Number(
        (
          await db
            .select({ n: count() })
            .from(encounters)
            .where(
              and(
                gte(
                  encounters.arrivedAt,
                  sql`date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
                ),
                ne(encounters.status, 'entered_in_error'),
                // Emergency visits are exempt (SUBSCRIPTION_MATRIX, ER-01).
                ne(encounters.type, 'emergency'),
              ),
            )
        )[0]?.n ?? 0,
      ),
    );
  }
}
