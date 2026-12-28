import 'reflect-metadata';
process.env.CLIENTFLOW_PROCESS = 'worker';

import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { SessionService } from './identity/session.service';

/**
 * Background worker: runs the job queue (email outbox, reminders, quote
 * expiry, webhook processing, simulator deliveries) and hourly housekeeping.
 * Several workers can run at once; jobs are claimed with SKIP LOCKED.
 */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  const sessions = app.get(SessionService);
  const housekeeping = setInterval(() => void sessions.purgeExpired().catch(() => undefined), 60 * 60_000);
  housekeeping.unref();
}

void bootstrap();
