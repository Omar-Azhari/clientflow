import { Module, RequestMethod } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { BookingsModule } from './bookings/bookings.module';
import { AllExceptionsFilter } from './common/exception.filter';
import { config } from './config';
import { CrmModule } from './crm/crm.module';
import { DbModule } from './db/db.module';
import { IdentityModule } from './identity/identity.module';
import { CoreModule } from './infra/core.module';
import { InvoicingModule } from './invoicing/invoicing.module';
import { NotificationsModule } from './notifications/notifications.module';
import { PaymentsModule } from './payments/payments.module';
import { PortalModule } from './portal/portal.module';
import { QuotingModule } from './quoting/quoting.module';
import { ReportsModule } from './reports/reports.module';
import { SystemModule } from './system/system.module';
import { TenantsModule } from './tenants/tenants.module';

/** Paths and keys never written to logs. */
export const LOG_REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  'req.headers["stripe-signature"]',
  'req.headers["x-simulator-signature"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.token',
];

/** Portal and invite URLs carry bearer tokens in the path; log them masked. */
export function maskTokenPath(url: string | undefined): string | undefined {
  return url?.replace(/\/(portal|invites)\/[A-Za-z0-9_-]{12,}/g, '/$1/[token]');
}

@Module({
  imports: [
    LoggerModule.forRoot({
      // Named wildcard: the default '*' triggers Nest 11's legacy route converter warning.
      forRoutes: [{ path: '{*splat}', method: RequestMethod.ALL }],
      pinoHttp: {
        level: config().logLevel,
        redact: { paths: LOG_REDACT_PATHS, censor: '[redacted]' },
        genReqId: (req: IncomingMessage, res: ServerResponse) => {
          const incoming = req.headers['x-request-id'];
          const id =
            typeof incoming === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(incoming) ? incoming : randomUUID();
          res.setHeader('x-request-id', id);
          return id;
        },
        serializers: {
          req: (req: { id: string; method: string; url: string }) => ({
            id: req.id,
            method: req.method,
            url: maskTokenPath(req.url),
          }),
          res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
        },
        autoLogging: { ignore: (req: IncomingMessage) => (req.url ?? '').startsWith('/api/health') },
        transport:
          !config().isProduction && process.env.NODE_ENV !== 'test'
            ? { target: 'pino/file', options: { destination: 1 } }
            : undefined,
      },
    }),
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ttl: 60_000, limit: Number(process.env.RATE_LIMIT_PER_MINUTE ?? 300) }],
      // The integration tests sign up many studios from one address. Only honoured under NODE_ENV=test.
      skipIf: () => process.env.NODE_ENV === 'test' && process.env.RATE_LIMIT_DISABLED === 'true',
    }),
    DbModule,
    CoreModule,
    NotificationsModule,
    TenantsModule,
    IdentityModule,
    CrmModule,
    BookingsModule,
    InvoicingModule,
    PaymentsModule,
    QuotingModule,
    PortalModule,
    ReportsModule,
    SystemModule,
  ],
  providers: [
    // Rate limiting runs before authentication so brute force is cut off early.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
