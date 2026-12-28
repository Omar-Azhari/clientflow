import { Global, Module } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { SessionService } from '../identity/session.service';
import { JobRegistry, JobRunner, JobsService } from '../jobs/jobs.service';
import { ClockService } from './clock.service';

/** Cross-cutting services every feature module uses. */
@Global()
@Module({
  providers: [ClockService, AuditService, JobRegistry, JobsService, JobRunner, SessionService],
  exports: [ClockService, AuditService, JobRegistry, JobsService, JobRunner, SessionService],
})
export class CoreModule {}
