import { Module } from '@nestjs/common';
import {
  BranchesController,
  DepartmentsController,
  HospitalsController,
  OrganizationController,
} from './api/controllers';
import { DepartmentsService } from './application/departments.service';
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
  ],
  exports: [OrganizationProvisioningService, OrganizationScopeResolver],
})
export class OrganizationModule {}
