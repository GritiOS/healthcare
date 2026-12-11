/** Public interface of the organization module. Other modules import only from here. */
export { OrganizationModule } from './organization.module';
export {
  OrganizationProvisioningService,
  type ProvisionedStructure,
} from './application/provisioning.service';
export { OrganizationScopeResolver } from './application/scope-resolver';
export { OrganizationDirectory, type BillingProfile } from './application/directory';
