import { Module } from '@nestjs/common';
import { SettingsModule } from '../../platform/settings';
import { ConfigurationCopiesController, OrganizationExportsController } from './api/controllers';
import { ConfigurationCopyService } from './application/configuration-copy.service';
import { OrganizationExportService } from './application/organization-export.service';

/**
 * Enterprise (Phase 16B): the owner's organization export (R16-24) and configuration copied between hospitals or
 * branches (R16-21). Single sign-on lives with authentication; sensitive records with the clinical record and
 * retention with patients.
 */
@Module({
  imports: [SettingsModule],
  controllers: [OrganizationExportsController, ConfigurationCopiesController],
  providers: [OrganizationExportService, ConfigurationCopyService],
})
export class EnterpriseModule {}
