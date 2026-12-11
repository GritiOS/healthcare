import { Module } from '@nestjs/common';
import { BranchesController, HospitalsController, OrganizationController } from './api/controllers';
import { BranchesService } from './application/branches.service';
import { HospitalsService } from './application/hospitals.service';
import { OrganizationService } from './application/organization.service';
import { OrganizationProvisioningService } from './application/provisioning.service';
import { OrganizationScopeResolver } from './application/scope-resolver';

/** Organization Management (catalog module B): organization profile, hospitals, branches. */
@Module({
  controllers: [OrganizationController, HospitalsController, BranchesController],
  providers: [
    OrganizationService,
    HospitalsService,
    BranchesService,
    OrganizationProvisioningService,
    OrganizationScopeResolver,
  ],
  exports: [OrganizationProvisioningService, OrganizationScopeResolver],
})
export class OrganizationModule {}
