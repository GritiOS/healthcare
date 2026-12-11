import { DynamicModule, Global, Module, Type } from '@nestjs/common';
import { SCOPE_RESOLVER, ScopeResolver } from './scopes';

/** Provides the scope resolver (implemented by the organization module) to platform services. */
@Global()
@Module({})
export class ScopesModule {
  static register(opts: { imports: DynamicModule['imports']; resolver: Type<ScopeResolver> }): DynamicModule {
    return {
      module: ScopesModule,
      imports: opts.imports,
      providers: [{ provide: SCOPE_RESOLVER, useExisting: opts.resolver }],
      exports: [SCOPE_RESOLVER],
    };
  }
}
