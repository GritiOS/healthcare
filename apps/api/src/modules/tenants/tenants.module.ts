import { Module } from '@nestjs/common';
import { OrganizationModule } from '../organization';
import { TenantsController } from './api/tenants.controller';
import { TenantsService } from './application/tenants.service';

/** Tenant directory and lifecycle (catalog module A, platform side). */
@Module({
  imports: [OrganizationModule],
  controllers: [TenantsController],
  providers: [TenantsService],
})
export class TenantsModule {}
