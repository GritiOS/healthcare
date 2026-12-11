import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  branchListQuerySchema,
  branchListSchema,
  branchSchema,
  createDepartmentSchema,
  CreateDepartmentInput,
  departmentListQuerySchema,
  departmentListSchema,
  departmentSchema,
  updateDepartmentSchema,
  UpdateDepartmentInput,
  createBranchSchema,
  CreateBranchInput,
  createHospitalSchema,
  CreateHospitalInput,
  hospitalListQuerySchema,
  hospitalListSchema,
  hospitalSchema,
  organizationSchema,
  reasonBodySchema,
  updateBranchSchema,
  UpdateBranchInput,
  updateHospitalSchema,
  UpdateHospitalInput,
  updateOrganizationSchema,
  UpdateOrganizationInput,
} from '@hms/contracts';
import { z } from 'zod';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService } from '../../../platform/database';
import { ApiContract, IfMatchVersion, ZBody, ZQuery } from '../../../platform/http';
import { BranchesService } from '../application/branches.service';
import { DepartmentsService } from '../application/departments.service';
import { HospitalsService } from '../application/hospitals.service';
import { OrganizationService } from '../application/organization.service';

const optionalReasonSchema = z.object({ reason: z.string().trim().min(3).max(500).optional() });
const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });

@ApiTags('Organization')
@TenantApi()
@Controller('api/v1/organization')
export class OrganizationController {
  constructor(
    private readonly db: DatabaseService,
    private readonly organization: OrganizationService,
  ) {}

  @Get()
  @RequirePermission('organization:view')
  @ApiContract({ summary: 'Organization profile', response: organizationSchema })
  get() {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => this.organization.get(db, tenantId));
  }

  @Patch()
  @RequirePermission('organization:edit')
  @ApiContract({
    summary: 'Update organization profile',
    body: updateOrganizationSchema,
    response: organizationSchema,
  })
  update(@ZBody(updateOrganizationSchema) body: UpdateOrganizationInput, @IfMatchVersion() version: number) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => this.organization.update(db, tenantId, body, version));
  }
}

@ApiTags('Hospitals')
@TenantApi()
@Controller('api/v1/hospitals')
export class HospitalsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly hospitals: HospitalsService,
  ) {}

  @Get()
  @RequirePermission('hospital:view')
  @ApiContract({ summary: 'List hospitals', query: hospitalListQuerySchema, response: hospitalListSchema })
  list(@ZQuery(hospitalListQuerySchema) q: z.infer<typeof hospitalListQuerySchema>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => this.hospitals.list(db, q));
  }

  @Post()
  @RequirePermission('hospital:create')
  @ApiContract({
    summary: 'Create a hospital',
    body: createHospitalSchema,
    response: hospitalSchema,
    status: 201,
  })
  create(@ZBody(createHospitalSchema) body: CreateHospitalInput) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => this.hospitals.create(db, tenantId, body));
  }

  @Get(':id')
  @RequirePermission('hospital:view')
  @ApiContract({ summary: 'Get a hospital', response: hospitalSchema })
  get(@Param('id', uuid) id: string) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => this.hospitals.get(db, id));
  }

  @Patch(':id')
  @RequirePermission('hospital:edit')
  @ApiContract({ summary: 'Update a hospital', body: updateHospitalSchema, response: hospitalSchema })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateHospitalSchema) body: UpdateHospitalInput,
    @IfMatchVersion() version: number,
  ) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) =>
      this.hospitals.update(db, tenantId, id, body, version),
    );
  }

  @Post(':id/activate')
  @HttpCode(200)
  @RequirePermission('hospital:edit')
  @ApiContract({ summary: 'Activate a hospital', body: optionalReasonSchema, response: hospitalSchema })
  activate(
    @Param('id', uuid) id: string,
    @ZBody(optionalReasonSchema) body: { reason?: string },
    @IfMatchVersion() version: number,
  ) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) =>
      this.hospitals.setActive(db, tenantId, id, true, version, body.reason),
    );
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('hospital:edit')
  @ApiContract({
    summary: 'Deactivate a hospital (never deleted)',
    body: reasonBodySchema,
    response: hospitalSchema,
  })
  deactivate(
    @Param('id', uuid) id: string,
    @ZBody(reasonBodySchema) body: { reason: string },
    @IfMatchVersion() version: number,
  ) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) =>
      this.hospitals.setActive(db, tenantId, id, false, version, body.reason),
    );
  }
}

@ApiTags('Branches')
@TenantApi()
@Controller('api/v1/branches')
export class BranchesController {
  constructor(
    private readonly db: DatabaseService,
    private readonly branches: BranchesService,
  ) {}

  @Get()
  @RequirePermission('branch:view')
  @ApiContract({ summary: 'List branches', query: branchListQuerySchema, response: branchListSchema })
  list(@ZQuery(branchListQuerySchema) q: z.infer<typeof branchListQuerySchema>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => this.branches.list(db, q));
  }

  @Post()
  @RequirePermission('branch:create')
  @ApiContract({
    summary: 'Create a branch (clinics are branches of type clinic)',
    body: createBranchSchema,
    response: branchSchema,
    status: 201,
  })
  create(@ZBody(createBranchSchema) body: CreateBranchInput) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => this.branches.create(db, tenantId, body));
  }

  @Get(':id')
  @RequirePermission('branch:view')
  @ApiContract({ summary: 'Get a branch', response: branchSchema })
  get(@Param('id', uuid) id: string) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => this.branches.get(db, id));
  }

  @Patch(':id')
  @RequirePermission('branch:edit')
  @ApiContract({ summary: 'Update a branch', body: updateBranchSchema, response: branchSchema })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateBranchSchema) body: UpdateBranchInput,
    @IfMatchVersion() version: number,
  ) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => this.branches.update(db, tenantId, id, body, version));
  }

  @Post(':id/activate')
  @HttpCode(200)
  @RequirePermission('branch:edit')
  @ApiContract({ summary: 'Activate a branch', body: optionalReasonSchema, response: branchSchema })
  activate(
    @Param('id', uuid) id: string,
    @ZBody(optionalReasonSchema) body: { reason?: string },
    @IfMatchVersion() version: number,
  ) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) =>
      this.branches.setActive(db, tenantId, id, true, version, body.reason),
    );
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('branch:edit')
  @ApiContract({
    summary: 'Deactivate a branch (never deleted)',
    body: reasonBodySchema,
    response: branchSchema,
  })
  deactivate(
    @Param('id', uuid) id: string,
    @ZBody(reasonBodySchema) body: { reason: string },
    @IfMatchVersion() version: number,
  ) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) =>
      this.branches.setActive(db, tenantId, id, false, version, body.reason),
    );
  }
}

@ApiTags('Departments')
@TenantApi()
@Controller('api/v1/departments')
export class DepartmentsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly departments: DepartmentsService,
  ) {}

  @Get()
  @RequirePermission('department:view')
  @ApiContract({
    summary: 'List departments',
    query: departmentListQuerySchema,
    response: departmentListSchema,
  })
  list(@ZQuery(departmentListQuerySchema) q: z.infer<typeof departmentListQuerySchema>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => this.departments.list(db, q));
  }

  @Post()
  @RequirePermission('department:create')
  @ApiContract({
    summary: 'Create a department in a branch',
    body: createDepartmentSchema,
    response: departmentSchema,
    status: 201,
  })
  create(@ZBody(createDepartmentSchema) body: CreateDepartmentInput) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => this.departments.create(db, tenantId, body));
  }

  @Get(':id')
  @RequirePermission('department:view')
  @ApiContract({ summary: 'Get a department', response: departmentSchema })
  get(@Param('id', uuid) id: string) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => this.departments.get(db, id));
  }

  @Patch(':id')
  @RequirePermission('department:edit')
  @ApiContract({ summary: 'Update a department', body: updateDepartmentSchema, response: departmentSchema })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateDepartmentSchema) body: UpdateDepartmentInput,
    @IfMatchVersion() version: number,
  ) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) =>
      this.departments.update(db, tenantId, id, body, version),
    );
  }

  @Post(':id/activate')
  @HttpCode(200)
  @RequirePermission('department:edit')
  @ApiContract({ summary: 'Activate a department', body: optionalReasonSchema, response: departmentSchema })
  activate(
    @Param('id', uuid) id: string,
    @ZBody(optionalReasonSchema) body: { reason?: string },
    @IfMatchVersion() version: number,
  ) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) =>
      this.departments.setActive(db, tenantId, id, true, version, body.reason),
    );
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('department:edit')
  @ApiContract({
    summary: 'Deactivate a department (never deleted)',
    body: reasonBodySchema,
    response: departmentSchema,
  })
  deactivate(
    @Param('id', uuid) id: string,
    @ZBody(reasonBodySchema) body: { reason: string },
    @IfMatchVersion() version: number,
  ) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) =>
      this.departments.setActive(db, tenantId, id, false, version, body.reason),
    );
  }
}
