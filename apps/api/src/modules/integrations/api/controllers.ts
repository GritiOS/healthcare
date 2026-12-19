import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  type RawBodyRequest,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  apiClientCreatedSchema,
  apiClientInputSchema,
  apiClientListSchema,
  apiClientSchema,
  credentialTestResultSchema,
  INTEGRATION_PROVIDERS,
  integrationCredentialInputSchema,
  integrationCredentialListSchema,
  integrationCredentialSchema,
  paymentLinkListSchema,
  paymentLinkSchema,
  updateWebhookSchema,
  webhookCreatedSchema,
  webhookDeliveryListSchema,
  webhookDeliverySchema,
  webhookInputSchema,
  webhookListSchema,
  webhookSchema,
  type IntegrationProvider,
} from '@hms/contracts';
import type { Request } from 'express';
import { z } from 'zod';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { ApiContract, Errors, IfMatchVersion, Public, ZBody } from '../../../platform/http';
import { AllowWhenReadOnly } from '../../../platform/tenancy';
import { ApiClientsService } from '../application/api-clients.service';
import { MessagingAdapters } from '../application/messaging';
import { PaymentLinksService } from '../application/payment-links.service';
import { CredentialsVault } from '../application/vault.service';
import { WebhooksService } from '../application/webhooks.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });
type In<T extends z.ZodType> = z.infer<T>;

abstract class TenantController {
  constructor(
    protected readonly db: DatabaseService,
    protected readonly entitlements: EntitlementService,
  ) {}
  protected tx<T>(fn: (db: Db, tenantId: string) => Promise<T>, feature?: string) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, async (db) => {
      if (feature) await this.entitlements.assertFeature(db, tenantId, feature);
      return fn(db, tenantId);
    });
  }
}

/** R16-30 credentials vault (organization-wide `integration:manage`; secrets are write-only, IN-10). */
@ApiTags('Integrations')
@TenantApi()
@Controller('api/v1/integrations/credentials')
export class CredentialsController extends TenantController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly vault: CredentialsVault,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('integration:manage')
  @ApiContract({
    summary: 'Saved provider credentials: settings and the names of saved secrets, never their values',
    response: integrationCredentialListSchema,
  })
  list() {
    return this.tx((db) => this.vault.list(db));
  }

  @Put()
  @RequirePermission('integration:manage')
  @ApiContract({
    summary:
      'Save the credentials of a provider (Razorpay, MSG91 SMS, WhatsApp Cloud API); secrets left out are kept',
    body: integrationCredentialInputSchema,
    response: integrationCredentialSchema,
  })
  save(@ZBody(integrationCredentialInputSchema) body: In<typeof integrationCredentialInputSchema>) {
    return this.tx((db, t) => this.vault.save(db, t, body));
  }

  @Post(':provider/test')
  @HttpCode(200)
  @RequirePermission('integration:manage')
  @ApiContract({
    summary: 'Test the connection with the saved credentials',
    response: credentialTestResultSchema,
  })
  test(@Param('provider') provider: string) {
    if (!(INTEGRATION_PROVIDERS as readonly string[]).includes(provider)) throw Errors.notFound('Provider');
    return this.tx((db, t) => this.vault.test(db, t, provider as IntegrationProvider));
  }
}

/** R16-31 API clients (needs `feature.module.api`). */
@ApiTags('Integrations')
@TenantApi()
@Controller('api/v1/api-clients')
export class ApiClientsController extends TenantController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly clients: ApiClientsService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('integration:manage')
  @ApiContract({ summary: 'API clients of the organization', response: apiClientListSchema })
  list() {
    return this.tx((_db, t) => this.clients.list(t), 'module.api');
  }

  @Post()
  @RequirePermission('integration:manage')
  @ApiContract({
    summary: 'Create an API client; its key is shown once',
    body: apiClientInputSchema,
    response: apiClientCreatedSchema,
    status: 201,
  })
  create(@ZBody(apiClientInputSchema) body: In<typeof apiClientInputSchema>) {
    return this.tx((db, t) => this.clients.create(db, t, body), 'module.api');
  }

  @Post(':id/revoke')
  @HttpCode(200)
  @AllowWhenReadOnly()
  @RequirePermission('integration:manage')
  @ApiContract({ summary: 'Revoke an API client (its key stops working at once)', response: apiClientSchema })
  revoke(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.clients.revoke(db, t, id));
  }
}

/** R16-32 webhooks (needs `feature.module.api`). */
@ApiTags('Integrations')
@TenantApi()
@Controller('api/v1')
export class WebhooksController extends TenantController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly webhooks: WebhooksService,
  ) {
    super(db, entitlements);
  }

  @Get('webhooks')
  @RequirePermission('integration:manage')
  @ApiContract({ summary: 'Webhook subscriptions', response: webhookListSchema })
  list() {
    return this.tx((db) => this.webhooks.list(db), 'module.api');
  }

  @Post('webhooks')
  @RequirePermission('integration:manage')
  @ApiContract({
    summary: 'Subscribe an https address to domain events; the signing secret is shown once',
    body: webhookInputSchema,
    response: webhookCreatedSchema,
    status: 201,
  })
  create(@ZBody(webhookInputSchema) body: In<typeof webhookInputSchema>) {
    return this.tx((db, t) => this.webhooks.create(db, t, body), 'module.api');
  }

  @Patch('webhooks/:id')
  @RequirePermission('integration:manage')
  @ApiContract({
    summary: 'Change, pause or resume a webhook',
    body: updateWebhookSchema,
    response: webhookSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateWebhookSchema) body: In<typeof updateWebhookSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.webhooks.update(db, t, id, version, body), 'module.api');
  }

  @Get('webhooks/:id/deliveries')
  @RequirePermission('integration:manage')
  @ApiContract({ summary: 'Delivery log of a webhook (latest 100)', response: webhookDeliveryListSchema })
  deliveries(@Param('id', uuid) id: string) {
    return this.tx((db) => this.webhooks.deliveries(db, id), 'module.api');
  }

  @Post('webhooks/:id/test')
  @HttpCode(200)
  @RequirePermission('integration:manage')
  @ApiContract({ summary: 'Send a webhook.test event now', response: webhookDeliverySchema })
  test(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.webhooks.sendTest(db, t, id), 'module.api');
  }

  @Post('webhook-deliveries/:id/redeliver')
  @HttpCode(200)
  @RequirePermission('integration:manage')
  @ApiContract({ summary: 'Deliver an event again now', response: webhookDeliverySchema })
  redeliver(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.webhooks.redeliver(db, t, id), 'module.api');
  }
}

/** R16-33 payment links of a bill. */
@ApiTags('Integrations')
@TenantApi()
@Controller('api/v1/bills/:id/payment-links')
export class PaymentLinksController extends TenantController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly links: PaymentLinksService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('bill:view')
  @ApiContract({ summary: 'Payment links of a bill', response: paymentLinkListSchema })
  list(@Param('id', uuid) id: string) {
    return this.tx((db) => this.links.forBill(db, id));
  }

  @Post()
  @RequirePermission('payment:collect')
  @ApiContract({
    summary: "A Razorpay payment link for the patient's balance",
    response: paymentLinkSchema,
    status: 201,
  })
  create(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.links.create(db, t, id));
  }
}

/** Provider callbacks: named by organization and an unguessable token, and signed where the provider signs. */
@ApiTags('Integrations')
@Public()
@Controller('api/v1/integration-callbacks')
export class CallbacksController {
  constructor(
    private readonly links: PaymentLinksService,
    private readonly messaging: MessagingAdapters,
  ) {}

  @Post('razorpay/:tenantId/:token')
  @HttpCode(200)
  @ApiContract({
    summary: 'Razorpay webhook (payment_link.paid), checked against X-Razorpay-Signature (IN-12)',
  })
  razorpay(
    @Param('tenantId', uuid) tenantId: string,
    @Param('token') token: string,
    @Req() req: RawBodyRequest<Request>,
  ) {
    return this.links.callback(
      tenantId,
      token,
      req.rawBody ?? Buffer.alloc(0),
      req.header('x-razorpay-signature'),
    );
  }

  @Post('msg91/:tenantId/:token')
  @HttpCode(200)
  @ApiContract({ summary: 'MSG91 delivery reports' })
  msg91(@Param('tenantId', uuid) tenantId: string, @Param('token') token: string, @Req() req: Request) {
    return this.messaging.smsReceipts(tenantId, token, req.body);
  }

  @Get('whatsapp/:tenantId/:token')
  @ApiContract({ summary: 'WhatsApp webhook verification (echoes hub.challenge)' })
  whatsappVerify(
    @Param('tenantId', uuid) tenantId: string,
    @Param('token') token: string,
    @Query('hub.mode') mode?: string,
    @Query('hub.verify_token') verifyToken?: string,
    @Query('hub.challenge') challenge?: string,
  ) {
    return this.messaging.whatsappVerify(tenantId, token, mode, verifyToken, challenge);
  }

  @Post('whatsapp/:tenantId/:token')
  @HttpCode(200)
  @ApiContract({ summary: 'WhatsApp message statuses, checked against X-Hub-Signature-256' })
  whatsapp(
    @Param('tenantId', uuid) tenantId: string,
    @Param('token') token: string,
    @Req() req: RawBodyRequest<Request>,
  ) {
    return this.messaging.whatsappReceipts(
      tenantId,
      token,
      req.rawBody ?? Buffer.alloc(0),
      req.header('x-hub-signature-256'),
    );
  }
}
