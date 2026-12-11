import { Injectable, Logger } from '@nestjs/common';
import { SubscriptionsService } from './subscriptions.service';

/** Daily/hourly lifecycle: renewals, scheduled changes, status transitions (AC-04). Clock is injectable for tests. */
@Injectable()
export class SubscriptionLifecycle {
  private readonly logger = new Logger(SubscriptionLifecycle.name);

  constructor(private readonly subscriptions: SubscriptionsService) {}

  async run(now = new Date()): Promise<{ processed: number; renewals: number; failures: number }> {
    let renewals = 0;
    let failures = 0;
    const tenants = await this.subscriptions.tenantsToProcess();
    for (const tenantId of tenants) {
      try {
        renewals += await this.subscriptions.rollOver(tenantId, now);
        await this.subscriptions.evaluate(tenantId, now);
      } catch (err) {
        failures += 1;
        this.logger.error({ err, tenantId }, 'Subscription lifecycle failed for tenant');
      }
    }
    return { processed: tenants.length, renewals, failures };
  }
}
