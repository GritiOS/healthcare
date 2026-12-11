import { Module } from '@nestjs/common';
import { AccessModule } from '../access';
import { OrganizationModule } from '../organization';
import { SubscriptionsModule } from '../subscriptions';
import { SignupController } from './api/signup.controller';
import { TenantsController } from './api/tenants.controller';
import { TenantsService } from './application/tenants.service';

/** Tenant directory and lifecycle (catalog module A, platform side). */
@Module({
  imports: [OrganizationModule, AccessModule, SubscriptionsModule],
  controllers: [TenantsController, SignupController],
  providers: [TenantsService],
})
export class TenantsModule {}
