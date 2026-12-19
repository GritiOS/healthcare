/** Public interface of the integrations module (Phase 16C). */
export { IntegrationsModule } from './integrations.module';
export { WebhooksService } from './application/webhooks.service';
export { CredentialsVault, type Saved } from './application/vault.service';
export { ApiClientsService, ApiKeyGuard, RequireScope } from './application/api-clients.service';
export { isPrivateAddress } from './application/webhooks.service';
export { ProviderError } from './domain/providers';
