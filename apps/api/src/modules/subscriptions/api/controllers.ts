import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  addonListSchema,
  addonSchema,
  buyAddonSchema,
  changePlanResultSchema,
  changePlanSchema,
  ChangePlanInput,
  createAddonSchema,
  createOverrideSchema,
  createPlanSchema,
  createPriceSchema,
  CreatePriceInput,
  entitlementMapSchema,
  extendTrialSchema,
  invoiceListQuerySchema,
  overrideSchema,
  planListSchema,
  planSchema,
  planVersionSchema,
  platformCancelSchema,
  platformChangePlanSchema,
  platformSettingKeySchema,
  platformSubscriptionSchema,
  priceSchema,
  purchasablePlanListSchema,
  recordPaymentSchema,
  RecordPaymentInput,
  saasInvoiceListSchema,
  saasInvoiceSchema,
  subscriptionSchema,
  updatePlanSchema,
  updatePlanVersionSchema,
  voidInvoiceSchema,
} from '@hms/contracts';
import { z } from 'zod';
import { PlatformApi, TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { ApiContract, IfMatchVersion, ZBody, ZQuery } from '../../../platform/http';
import { AllowWhenReadOnly } from '../../../platform/tenancy';
import { CatalogService } from '../application/catalog.service';
import { InvoicesService } from '../application/invoices.service';
import { SubscriptionLifecycle } from '../application/lifecycle.service';
import { PlatformSettingsService } from '../application/platform-settings.service';
import { SubscriptionsService } from '../application/subscriptions.service';

const uuid = new ParseUUIDPipe({ errorHttpStatusCode: 404 });
const statusOnly = z.object({ status: z.enum(['active', 'retired']) });

/** Tenant side: own subscription, usage and invoices; owners change plan, buy add-ons or cancel. */
@ApiTags('Subscription')
@TenantApi()
@AllowWhenReadOnly()
@Controller('api/v1/subscription')
export class TenantSubscriptionController {
  constructor(
    private readonly subscriptions: SubscriptionsService,
    private readonly catalog: CatalogService,
    private readonly invoices: InvoicesService,
  ) {}

  @Get()
  @RequirePermission('subscription:view')
  @ApiContract({
    summary: 'Current subscription, limits, usage and outstanding balance',
    response: subscriptionSchema,
  })
  get() {
    return this.subscriptions.view(RequestContextStore.requireTenantId());
  }

  @Get('plans')
  @RequirePermission('subscription:view')
  @ApiContract({ summary: 'Plans and add-ons available for purchase', response: purchasablePlanListSchema })
  async plans() {
    const plans = await this.catalog.listPlans({ publicOnly: true });
    return {
      data: plans
        .map((p) => ({ p, v: p.versions.find((v) => v.status === 'published') }))
        .filter((x) => x.v)
        .map(({ p, v }) => ({
          code: p.code,
          name: p.name,
          description: p.description,
          entitlements: v!.entitlements,
          prices: v!.prices,
        })),
      addons: await this.catalog.listAddons({ activeOnly: true }),
    };
  }

  @Post('change')
  @HttpCode(200)
  @RequirePermission('subscription:manage')
  @ApiContract({
    summary: 'Convert the trial, upgrade (immediate) or downgrade (at period end)',
    body: changePlanSchema,
    response: changePlanResultSchema,
  })
  async change(@ZBody(changePlanSchema) body: ChangePlanInput, @IfMatchVersion() version: number) {
    const tenantId = RequestContextStore.requireTenantId();
    const r = await this.subscriptions.changePlan(tenantId, body, version);
    return { ...r, subscription: await this.subscriptions.view(tenantId) };
  }

  @Post('addons')
  @HttpCode(200)
  @RequirePermission('subscription:manage')
  @ApiContract({
    summary: 'Buy an add-on (prorated to the period end)',
    body: buyAddonSchema,
    response: subscriptionSchema,
  })
  async buy(@ZBody(buyAddonSchema) body: { addonCode: string; quantity: number }) {
    const tenantId = RequestContextStore.requireTenantId();
    await this.subscriptions.buyAddon(tenantId, body.addonCode, body.quantity);
    return this.subscriptions.view(tenantId);
  }

  @Post('cancel')
  @HttpCode(200)
  @RequirePermission('subscription:manage')
  @ApiContract({
    summary: 'Cancel at the end of the period (trials end now)',
    body: z.object({ reason: z.string().trim().min(3).max(500) }),
    response: subscriptionSchema,
  })
  async cancel(
    @ZBody(z.object({ reason: z.string().trim().min(3).max(500) })) body: { reason: string },
    @IfMatchVersion() version: number,
  ) {
    const tenantId = RequestContextStore.requireTenantId();
    await this.subscriptions.cancel(tenantId, { immediate: false, reason: body.reason }, version);
    return this.subscriptions.view(tenantId);
  }

  @Post('undo-cancel')
  @HttpCode(200)
  @RequirePermission('subscription:manage')
  @ApiContract({ summary: 'Withdraw a scheduled cancellation', response: subscriptionSchema })
  async undo(@IfMatchVersion() version: number) {
    const tenantId = RequestContextStore.requireTenantId();
    await this.subscriptions.undoCancel(tenantId, version);
    return this.subscriptions.view(tenantId);
  }

  @Get('invoices')
  @RequirePermission('subscription:view')
  @ApiContract({
    summary: 'Invoices of this organization',
    response: z.object({ data: z.array(saasInvoiceSchema) }),
  })
  async listInvoices() {
    return { data: await this.invoices.forTenant(RequestContextStore.requireTenantId()) };
  }

  @Get('invoices/:id')
  @RequirePermission('subscription:view')
  @ApiContract({ summary: 'An invoice of this organization', response: saasInvoiceSchema })
  invoice(@Param('id', uuid) id: string) {
    return this.invoices.get(id, RequestContextStore.requireTenantId());
  }
}

@ApiTags('Platform · Plans')
@PlatformApi()
@Controller('api/v1/platform')
export class PlatformCatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get('plans')
  @RequirePermission('platform.plan:view')
  @ApiContract({ summary: 'Plans with versions, entitlements and current prices', response: planListSchema })
  async plans() {
    return { data: await this.catalog.listPlans() };
  }

  @Post('plans')
  @RequirePermission('platform.plan:edit')
  @ApiContract({
    summary: 'Create a plan (with an empty draft version)',
    body: createPlanSchema,
    response: planSchema,
    status: 201,
  })
  createPlan(@ZBody(createPlanSchema) body: z.infer<typeof createPlanSchema>) {
    return this.catalog.createPlan(body);
  }

  @Patch('plans/:id')
  @RequirePermission('platform.plan:edit')
  @ApiContract({ summary: 'Update plan details', body: updatePlanSchema, response: planSchema })
  updatePlan(
    @Param('id', uuid) id: string,
    @ZBody(updatePlanSchema) body: Record<string, unknown>,
    @IfMatchVersion() version: number,
  ) {
    return this.catalog.updatePlan(id, body, version);
  }

  @Post('plans/:id/versions')
  @RequirePermission('platform.plan:edit')
  @ApiContract({
    summary: 'Create a draft version copied from the latest version',
    response: planVersionSchema,
    status: 201,
  })
  draft(@Param('id', uuid) id: string) {
    return this.catalog.createDraft(id);
  }

  @Patch('plan-versions/:id')
  @RequirePermission('platform.plan:edit')
  @ApiContract({
    summary: 'Update grace/restriction days or notes of a draft',
    body: updatePlanVersionSchema,
    response: planVersionSchema,
  })
  updateVersion(
    @Param('id', uuid) id: string,
    @ZBody(updatePlanVersionSchema) body: z.infer<typeof updatePlanVersionSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.catalog.updateVersion(id, body, version);
  }

  @Put('plan-versions/:id/entitlements')
  @RequirePermission('platform.plan:edit')
  @ApiContract({
    summary: 'Replace the entitlements of a draft version',
    body: entitlementMapSchema,
    response: planVersionSchema,
  })
  setEntitlements(
    @Param('id', uuid) id: string,
    @ZBody(entitlementMapSchema) body: z.infer<typeof entitlementMapSchema>,
  ) {
    return this.catalog.setVersionEntitlements(id, body);
  }

  @Post('plan-versions/:id/publish')
  @HttpCode(200)
  @RequirePermission('platform.plan:edit')
  @ApiContract({ summary: 'Publish a draft (immutable from now on)', response: planVersionSchema })
  publish(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.catalog.publish(id, version);
  }

  @Post('plan-versions/:id/prices')
  @RequirePermission('platform.plan:edit')
  @ApiContract({
    summary: 'Add a price (effective now or from a date)',
    body: createPriceSchema,
    response: priceSchema,
    status: 201,
  })
  planPrice(@Param('id', uuid) id: string, @ZBody(createPriceSchema) body: CreatePriceInput) {
    return this.catalog.addPrice({ planVersionId: id }, body);
  }

  @Get('addons')
  @RequirePermission('platform.plan:view')
  @ApiContract({ summary: 'Add-ons', response: addonListSchema })
  async addons() {
    return { data: await this.catalog.listAddons() };
  }

  @Post('addons')
  @RequirePermission('platform.plan:edit')
  @ApiContract({ summary: 'Create an add-on', body: createAddonSchema, response: addonSchema, status: 201 })
  createAddon(@ZBody(createAddonSchema) body: z.infer<typeof createAddonSchema>) {
    return this.catalog.createAddon(body);
  }

  @Put('addons/:id/entitlements')
  @RequirePermission('platform.plan:edit')
  @ApiContract({
    summary: 'Set what an unsold add-on grants',
    body: entitlementMapSchema,
    response: addonSchema,
  })
  addonEntitlements(
    @Param('id', uuid) id: string,
    @ZBody(entitlementMapSchema) body: z.infer<typeof entitlementMapSchema>,
  ) {
    return this.catalog.setAddonEntitlements(id, body);
  }

  @Post('addons/:id/prices')
  @RequirePermission('platform.plan:edit')
  @ApiContract({
    summary: 'Add an add-on price',
    body: createPriceSchema,
    response: priceSchema,
    status: 201,
  })
  addonPrice(@Param('id', uuid) id: string, @ZBody(createPriceSchema) body: CreatePriceInput) {
    return this.catalog.addPrice({ addonId: id }, body);
  }

  @Patch('addons/:id')
  @RequirePermission('platform.plan:edit')
  @ApiContract({ summary: 'Activate or retire an add-on', body: statusOnly, response: addonSchema })
  addonStatus(
    @Param('id', uuid) id: string,
    @ZBody(statusOnly) body: { status: 'active' | 'retired' },
    @IfMatchVersion() version: number,
  ) {
    return this.catalog.setAddonStatus(id, body.status, version);
  }
}

@ApiTags('Platform · Subscriptions')
@PlatformApi()
@Controller('api/v1/platform')
export class PlatformSubscriptionsController {
  constructor(
    private readonly subscriptions: SubscriptionsService,
    private readonly invoices: InvoicesService,
    private readonly lifecycle: SubscriptionLifecycle,
    private readonly settings: PlatformSettingsService,
  ) {}

  private async detail(tenantId: string) {
    return {
      subscription: await this.subscriptions.view(tenantId),
      overrides: await this.subscriptions.listOverrides(tenantId),
      invoices: await this.invoices.forTenant(tenantId),
    };
  }

  @Get('tenants/:tenantId/subscription')
  @RequirePermission('platform.subscription:view')
  @ApiContract({
    summary: 'Subscription, overrides and invoices of a tenant',
    response: platformSubscriptionSchema,
  })
  get(@Param('tenantId', uuid) tenantId: string) {
    return this.detail(tenantId);
  }

  @Post('tenants/:tenantId/subscription/change')
  @HttpCode(200)
  @RequirePermission('platform.subscription:edit')
  @ApiContract({
    summary: 'Change plan (optionally without an invoice for contract deals)',
    body: platformChangePlanSchema,
    response: platformSubscriptionSchema,
  })
  async change(
    @Param('tenantId', uuid) tenantId: string,
    @ZBody(platformChangePlanSchema) body: z.infer<typeof platformChangePlanSchema>,
    @IfMatchVersion() version: number,
  ) {
    await this.subscriptions.changePlan(tenantId, body, version);
    return this.detail(tenantId);
  }

  @Post('tenants/:tenantId/subscription/extend-trial')
  @HttpCode(200)
  @RequirePermission('platform.subscription:edit')
  @ApiContract({ summary: 'Extend a trial', body: extendTrialSchema, response: platformSubscriptionSchema })
  async extend(
    @Param('tenantId', uuid) tenantId: string,
    @ZBody(extendTrialSchema) body: { days: number; reason: string },
  ) {
    await this.subscriptions.extendTrial(tenantId, body.days, body.reason);
    return this.detail(tenantId);
  }

  @Post('tenants/:tenantId/subscription/cancel')
  @HttpCode(200)
  @RequirePermission('platform.subscription:edit')
  @ApiContract({
    summary: 'Cancel now or at period end',
    body: platformCancelSchema,
    response: platformSubscriptionSchema,
  })
  async cancel(
    @Param('tenantId', uuid) tenantId: string,
    @ZBody(platformCancelSchema) body: { immediate: boolean; reason: string },
    @IfMatchVersion() version: number,
  ) {
    await this.subscriptions.cancel(tenantId, body, version);
    return this.detail(tenantId);
  }

  @Post('tenants/:tenantId/overrides')
  @RequirePermission('platform.subscription:edit')
  @ApiContract({
    summary: 'Add a tenant-specific entitlement override',
    body: createOverrideSchema,
    response: overrideSchema,
    status: 201,
  })
  override(
    @Param('tenantId', uuid) tenantId: string,
    @ZBody(createOverrideSchema) body: z.infer<typeof createOverrideSchema>,
  ) {
    return this.subscriptions.addOverride(tenantId, body);
  }

  @Post('overrides/:id/revoke')
  @HttpCode(204)
  @RequirePermission('platform.subscription:edit')
  @ApiContract({ summary: 'Revoke an override', status: 204 })
  async revoke(@Param('id', uuid) id: string): Promise<void> {
    await this.subscriptions.revokeOverride(id);
  }

  @Get('invoices')
  @RequirePermission('platform.subscription:view')
  @ApiContract({ summary: 'SaaS invoices', query: invoiceListQuerySchema, response: saasInvoiceListSchema })
  list(@ZQuery(invoiceListQuerySchema) q: z.infer<typeof invoiceListQuerySchema>) {
    return this.invoices.list(q);
  }

  @Get('invoices/:id')
  @RequirePermission('platform.subscription:view')
  @ApiContract({ summary: 'A SaaS invoice', response: saasInvoiceSchema })
  invoice(@Param('id', uuid) id: string) {
    return this.invoices.get(id);
  }

  @Post('invoices/:id/payments')
  @RequirePermission('platform.payment:record')
  @ApiContract({
    summary: 'Record a payment received (manual)',
    body: recordPaymentSchema,
    response: saasInvoiceSchema,
    status: 201,
  })
  async pay(
    @Param('id', uuid) id: string,
    @ZBody(recordPaymentSchema) body: RecordPaymentInput,
    @IfMatchVersion() version: number,
  ) {
    const { tenantId } = await this.invoices.recordPayment(id, body, version);
    await this.subscriptions.evaluate(tenantId);
    return this.invoices.get(id);
  }

  @Post('invoices/:id/void')
  @HttpCode(200)
  @RequirePermission('platform.payment:record')
  @ApiContract({ summary: 'Void an unpaid invoice', body: voidInvoiceSchema, response: saasInvoiceSchema })
  async void(
    @Param('id', uuid) id: string,
    @ZBody(voidInvoiceSchema) body: { reason: string },
    @IfMatchVersion() version: number,
  ) {
    const { tenantId } = await this.invoices.void(id, body.reason, version);
    await this.subscriptions.evaluate(tenantId);
    return this.invoices.get(id);
  }

  @Post('subscriptions/run-lifecycle')
  @HttpCode(200)
  @RequirePermission('platform.subscription:edit')
  @ApiContract({ summary: 'Run renewals and status transitions now (also scheduled hourly)' })
  run() {
    return this.lifecycle.run();
  }

  @Get('settings')
  @RequirePermission('platform.subscription:view')
  @ApiContract({ summary: 'Platform billing settings' })
  async getSettings() {
    return { data: await this.settings.all() };
  }

  @Put('settings/:key')
  @RequirePermission('platform.settings:edit')
  @ApiContract({
    summary: 'Change a platform billing setting (If-Match required)',
    body: z.object({ value: z.unknown() }),
  })
  putSetting(
    @Param('key') key: string,
    @ZBody(z.object({ value: z.unknown() })) body: { value: unknown },
    @IfMatchVersion() version: number,
  ) {
    const k = platformSettingKeySchema.parse(key);
    return this.settings.put(k, body.value, version);
  }
}
