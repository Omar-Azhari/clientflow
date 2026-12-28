import { Module } from '@nestjs/common';
import { InvoicingModule } from '../invoicing/invoicing.module';
import { PaymentsService } from './payments.service';
import { WebhooksController } from './webhooks.controller';

@Module({
  imports: [InvoicingModule],
  providers: [PaymentsService],
  controllers: [WebhooksController],
  exports: [PaymentsService],
})
export class PaymentsModule {}
