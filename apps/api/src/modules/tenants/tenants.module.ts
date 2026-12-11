import { Module } from '@nestjs/common';
import { AccessModule } from '../access';
import { OrganizationModule } from '../organization';
import { TenantsController } from './api/tenants.controller';
import { TenantsService } from './application/tenants.service';

/** Tenant directory and lifecycle (catalog module A, platform side). */
@Module({
  imports: [OrganizationModule, AccessModule],
  controllers: [TenantsController],
  providers: [TenantsService],
})
export class TenantsModule {}
