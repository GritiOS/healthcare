import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  billSchema,
  closePrescriptionSchema,
  creditNoteSchema,
  dispenseViewQuerySchema,
  dispenseViewSchema,
  pharmacyQueueQuerySchema,
  pharmacyQueueSchema,
  pharmacyReturnSchema,
  PharmacyReturnInput,
  pharmacySaleSchema,
  PharmacySaleInput,
  pharmacySalesQuerySchema,
  pharmacySalesSchema,
} from '@hms/contracts';
import { z } from 'zod';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { DatabaseService } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { ApiContract, ZBody, ZQuery } from '../../../platform/http';
import { AllowWhenReadOnly } from '../../../platform/tenancy';
import { PharmacyController } from '../../inventory';
import { PharmacyService } from '../application/pharmacy.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });

@ApiTags('Pharmacy')
@TenantApi()
@Controller('api/v1/pharmacy')
export class PharmacyApiController extends PharmacyController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly pharmacy: PharmacyService,
  ) {
    super(db, entitlements);
  }

  @Get('queue')
  @RequirePermission('pharmacy:dispense')
  @ApiContract({
    summary: 'Signed prescriptions of the last 7 days with something left to dispense (R13-23)',
    query: pharmacyQueueQuerySchema,
    response: pharmacyQueueSchema,
  })
  queue(@ZQuery(pharmacyQueueQuerySchema) q: z.infer<typeof pharmacyQueueQuerySchema>) {
    return this.tx((db) => this.pharmacy.queue(db, q));
  }

  @Get('prescriptions/:id')
  @RequirePermission('pharmacy:dispense')
  @ApiContract({
    summary: 'A prescription with dispensed units and stock in the store',
    query: dispenseViewQuerySchema,
    response: dispenseViewSchema,
  })
  view(
    @Param('id', uuid) id: string,
    @ZQuery(dispenseViewQuerySchema) q: z.infer<typeof dispenseViewQuerySchema>,
  ) {
    return this.tx((db, t) => this.pharmacy.view(db, t, id, q.storeId));
  }

  @Post('prescriptions/:id/close')
  @HttpCode(200)
  @RequirePermission('pharmacy:dispense')
  @ApiContract({
    summary: 'Take a prescription off the queue with the rest not dispensed',
    body: closePrescriptionSchema,
  })
  close(@Param('id', uuid) id: string, @ZBody(closePrescriptionSchema) body: { reason: string }) {
    return this.tx((db, t) => this.pharmacy.close(db, t, id, body.reason));
  }

  @Get('sales')
  @RequirePermission('pharmacy:dispense')
  @ApiContract({
    summary: 'Pharmacy bills of a store on a day',
    query: pharmacySalesQuerySchema,
    response: pharmacySalesSchema,
  })
  sales(@ZQuery(pharmacySalesQuerySchema) q: z.infer<typeof pharmacySalesQuerySchema>) {
    return this.tx((db, t) => this.pharmacy.sales(db, t, q));
  }

  @Post('sales')
  @RequirePermission('pharmacy:dispense')
  @ApiContract({
    summary:
      'Dispense a prescription or sell at the counter: FEFO batches, MRP with tax included (R13-23 to R13-25)',
    body: pharmacySaleSchema,
    response: billSchema,
    status: 201,
  })
  sell(@ZBody(pharmacySaleSchema) body: PharmacySaleInput) {
    return this.tx((db, t) => this.pharmacy.sell(db, t, body));
  }

  @Post('bills/:id/returns')
  @RequirePermission('pharmacy:dispense')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Customer return: credit note with quantities; stock back or written off when damaged (R13-26)',
    body: pharmacyReturnSchema,
    response: creditNoteSchema,
    status: 201,
  })
  returnSale(@Param('id', uuid) id: string, @ZBody(pharmacyReturnSchema) body: PharmacyReturnInput) {
    return this.tx((db, t) => this.pharmacy.returnSale(db, t, id, body));
  }
}
