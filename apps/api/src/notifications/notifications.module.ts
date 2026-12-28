import { Module } from '@nestjs/common';
import { PortalTokenService } from '../portal/portal-token.service';
import { EmailService } from './email.service';
import { RemindersService } from './reminders.service';

@Module({
  providers: [EmailService, RemindersService, PortalTokenService],
  exports: [EmailService, RemindersService, PortalTokenService],
})
export class NotificationsModule {}
