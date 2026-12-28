import { Module } from '@nestjs/common';
import { CrmModule } from '../crm/crm.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { HealthController } from './health.controller';
import { OpsService } from './ops.service';
import { DemoController, PortalLinksController, SystemController } from './system.controller';

@Module({
  imports: [NotificationsModule, CrmModule],
  providers: [OpsService],
  controllers: [HealthController, SystemController, PortalLinksController, DemoController],
})
export class SystemModule {}
