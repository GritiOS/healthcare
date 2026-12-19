import { Module } from '@nestjs/common';
import { AppointmentsModule } from '../appointments';
import { BillingModule } from '../billing';
import {
  ApiClientsController,
  CallbacksController,
  CredentialsController,
  PaymentLinksController,
  WebhooksController,
} from './api/controllers';
import { ExternalApiController } from './api/external.controller';
import { ApiClientsService, ApiKeyGuard } from './application/api-clients.service';
import { MessagingAdapters } from './application/messaging';
import { PaymentLinksService } from './application/payment-links.service';
import { CredentialsVault } from './application/vault.service';
import { WebhooksService } from './application/webhooks.service';

/**
 * Integration platform (Phase 16C): the credentials vault, API clients and the external API, webhooks from the
 * outbox, online payment links with signed callbacks, and the SMS and WhatsApp senders of the notification service.
 */
@Module({
  imports: [AppointmentsModule, BillingModule],
  controllers: [
    CredentialsController,
    ApiClientsController,
    WebhooksController,
    PaymentLinksController,
    CallbacksController,
    ExternalApiController,
  ],
  providers: [
    CredentialsVault,
    ApiClientsService,
    ApiKeyGuard,
    WebhooksService,
    PaymentLinksService,
    MessagingAdapters,
  ],
  exports: [WebhooksService, CredentialsVault, ApiClientsService, ApiKeyGuard],
})
export class IntegrationsModule {}
