import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { PaymentsModule } from '../payments/payments.module';
import { QuotingModule } from '../quoting/quoting.module';
import { PortalController } from './portal.controller';
import { PortalService } from './portal.service';

@Module({
  imports: [QuotingModule, PaymentsModule, NotificationsModule],
  providers: [PortalService],
  controllers: [PortalController],
})
export class PortalModule {}
