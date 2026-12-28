import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { ClientsService } from './clients.service';
import { ClientsController, EnquiriesController } from './crm.controller';
import { EnquiriesService } from './enquiries.service';

@Module({
  imports: [NotificationsModule],
  providers: [ClientsService, EnquiriesService],
  controllers: [ClientsController, EnquiriesController],
  exports: [ClientsService, EnquiriesService],
})
export class CrmModule {}
