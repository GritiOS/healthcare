import { DynamicModule, Module, Type } from '@nestjs/common';
import { SCOPE_RESOLVER, ScopeResolver } from './scope-resolver';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';

/**
 * Settings service and API. The composition root supplies the scope resolver (implemented by the organization
 * module) so platform code never imports domain modules.
 */
@Module({})
export class SettingsModule {
  static register(opts: { imports: DynamicModule['imports']; resolver: Type<ScopeResolver> }): DynamicModule {
    return {
      module: SettingsModule,
      imports: opts.imports,
      controllers: [SettingsController],
      providers: [SettingsService, { provide: SCOPE_RESOLVER, useExisting: opts.resolver }],
      exports: [SettingsService],
    };
  }
}
