import { Module, OnModuleInit } from '@nestjs/common';
import { count, eq } from 'drizzle-orm';
import { UsageRegistry } from '../../platform/usage';
import { branches, hospitals } from './infrastructure/schema';
import {
  BranchesController,
  DepartmentsController,
  HospitalsController,
  OrganizationController,
} from './api/controllers';
import { DepartmentsService } from './application/departments.service';
import { OrganizationDirectory } from './application/directory';
import { BranchesService } from './application/branches.service';
import { HospitalsService } from './application/hospitals.service';
import { OrganizationService } from './application/organization.service';
import { OrganizationProvisioningService } from './application/provisioning.service';
import { OrganizationScopeResolver } from './application/scope-resolver';

/** Organization Management (catalog module B): organization profile, hospitals, branches. */
@Module({
  controllers: [OrganizationController, HospitalsController, BranchesController, DepartmentsController],
  providers: [
    OrganizationService,
    HospitalsService,
    BranchesService,
    DepartmentsService,
    OrganizationProvisioningService,
    OrganizationScopeResolver,
    OrganizationDirectory,
  ],
  exports: [OrganizationProvisioningService, OrganizationScopeResolver, OrganizationDirectory],
})
export class OrganizationModule implements OnModuleInit {
  constructor(private readonly usage: UsageRegistry) {}

  /** Usage gauges for the subscription engine (active hospitals and branches). */
  onModuleInit(): void {
    const active =
      (table: typeof hospitals | typeof branches) =>
      async (db: Parameters<Parameters<UsageRegistry['registerGauge']>[1]>[0]) =>
        Number((await db.select({ n: count() }).from(table).where(eq(table.isActive, true)))[0]?.n ?? 0);
    this.usage.registerGauge('hospitals', active(hospitals));
    this.usage.registerGauge('branches', active(branches));
  }
}
