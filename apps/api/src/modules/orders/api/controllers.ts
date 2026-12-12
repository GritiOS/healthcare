import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  cancelOrderSchema,
  CreateDoctorSetInput,
  createDoctorSetSchema,
  CreateOrdersInput,
  createOrdersSchema,
  DoctorSetKind,
  doctorSetListSchema,
  doctorSetQuerySchema,
  doctorSetSchema,
  patientOrdersQuerySchema,
  serviceOrderListSchema,
  serviceOrderSchema,
  updateDoctorSetSchema,
} from '@hms/contracts';
import { z } from 'zod';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { ApiContract, IfMatchVersion, ZBody, ZQuery } from '../../../platform/http';
import { DoctorSetsService } from '../application/doctor-sets.service';
import { OrdersService } from '../application/orders.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });

abstract class TenantController {
  constructor(protected readonly db: DatabaseService) {}
  protected tx<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => fn(db, tenantId));
  }
}

/** Investigation and procedure orders (Phase 11). Orders post charges, so they stop in read-only states. */
@ApiTags('Orders')
@TenantApi()
@Controller('api/v1')
export class OrdersController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly orders: OrdersService,
  ) {
    super(db);
  }

  @Get('visits/:id/orders')
  @RequirePermission('order:view')
  @ApiContract({ summary: 'Orders of a visit', response: serviceOrderListSchema })
  forVisit(@Param('id', uuid) id: string) {
    return this.tx((db) => this.orders.forVisit(db, id));
  }

  @Post('visits/:id/orders')
  @RequirePermission('order:create')
  @ApiContract({
    summary: 'Order lab, radiology or procedure services (numbered; charged at the tariff)',
    body: createOrdersSchema,
    response: serviceOrderListSchema,
    status: 201,
  })
  create(@Param('id', uuid) id: string, @ZBody(createOrdersSchema) body: CreateOrdersInput) {
    return this.tx((db, t) => this.orders.create(db, t, id, body));
  }

  @Get('patients/:id/orders')
  @RequirePermission('order:view')
  @ApiContract({
    summary: 'Orders of a patient across visits',
    query: patientOrdersQuerySchema,
    response: serviceOrderListSchema,
  })
  forPatient(@Param('id', uuid) id: string, @ZQuery(patientOrdersQuerySchema) q: { limit: number }) {
    return this.tx((db) => this.orders.forPatient(db, id, q.limit));
  }

  @Post('orders/:id/cancel')
  @HttpCode(200)
  @RequirePermission('order:create')
  @ApiContract({
    summary: 'Cancel an order with a reason (cancels its unbilled charge)',
    body: cancelOrderSchema,
    response: serviceOrderSchema,
  })
  cancel(
    @Param('id', uuid) id: string,
    @ZBody(cancelOrderSchema) body: { reason: string },
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.orders.cancel(db, t, id, version, body.reason));
  }
}

/** A doctor's personal sets (R11-9): only the owner sees and changes them. */
@ApiTags('Doctor sets')
@TenantApi()
@Controller('api/v1/doctor-sets')
export class DoctorSetsController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly sets: DoctorSetsService,
  ) {
    super(db);
  }

  @Get()
  @RequirePermission('clinical_document:write')
  @ApiContract({
    summary: 'My prescription and order sets',
    query: doctorSetQuerySchema,
    response: doctorSetListSchema,
  })
  list(@ZQuery(doctorSetQuerySchema) q: { kind?: DoctorSetKind }) {
    return this.tx((db) => this.sets.list(db, q.kind));
  }

  @Post()
  @RequirePermission('clinical_document:write')
  @ApiContract({
    summary: 'Create a set',
    body: createDoctorSetSchema,
    response: doctorSetSchema,
    status: 201,
  })
  create(@ZBody(createDoctorSetSchema) body: CreateDoctorSetInput) {
    return this.tx((db, t) => this.sets.create(db, t, body));
  }

  @Patch(':id')
  @RequirePermission('clinical_document:write')
  @ApiContract({
    summary: 'Rename, change or deactivate a set',
    body: updateDoctorSetSchema,
    response: doctorSetSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateDoctorSetSchema) body: z.infer<typeof updateDoctorSetSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.sets.update(db, t, id, version, body));
  }
}
