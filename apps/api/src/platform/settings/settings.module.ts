import { Module } from '@nestjs/common';
import { DocumentNumberService } from '../numbering/document-numbers.service';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';

/**
 * Settings service and API, and the setting-driven document numbering. The scope resolver comes from the global
 * ScopesModule.
 */
@Module({
  controllers: [SettingsController],
  providers: [SettingsService, DocumentNumberService],
  exports: [SettingsService, DocumentNumberService],
})
export class SettingsModule {}
