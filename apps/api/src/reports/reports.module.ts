import { Module } from '@nestjs/common';
import { CrmModule } from '../crm/crm.module';
import { PaymentsModule } from '../payments/payments.module';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

@Module({
  imports: [CrmModule, PaymentsModule],
  providers: [ReportsService],
  controllers: [ReportsController],
})
export class ReportsModule {}
