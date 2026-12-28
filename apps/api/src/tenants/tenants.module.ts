import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { CatalogService } from './catalog.service';
import { OrganizationService } from './organization.service';
import { TeamService } from './team.service';
import { SettingsController } from './tenants.controller';

@Module({
  imports: [NotificationsModule],
  providers: [OrganizationService, TeamService, CatalogService],
  controllers: [SettingsController],
  exports: [OrganizationService, CatalogService],
})
export class TenantsModule {}
