import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { createValidationPipe } from './common/validation';
import { config } from './config';

export function buildOpenApi(app: NestExpressApplication) {
  const doc = new DocumentBuilder()
    .setTitle('ClientFlow API')
    .setDescription(
      'Studio operations API. Authenticated routes use the `cf_session` cookie plus an `x-csrf-token` header on unsafe methods. ' +
        'Portal routes are authorised by the link token in the path. Errors share one shape: `{ error: { code, message, details?, requestId } }`.',
    )
    .setVersion('0.1.0')
    .addCookieAuth('cf_session')
    .build();
  return SwaggerModule.createDocument(app, doc);
}

/** Shared by main.ts and the integration tests so both run the same pipeline. */
export function configureApp(app: NestExpressApplication, opts: { logger?: boolean } = {}): void {
  if (opts.logger !== false) app.useLogger(app.get(Logger));
  app.set('trust proxy', config().trustProxy ? 1 : false);
  app.disable('x-powered-by');
  app.use(
    helmet({
      // The API serves JSON (and the Swagger page in development); the web app sets its own CSP.
      contentSecurityPolicy: config().isProduction ? undefined : false,
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );
  app.use(cookieParser());
  app.useBodyParser('json', { limit: '100kb' });
  app.useBodyParser('urlencoded', { limit: '20kb', extended: false });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(createValidationPipe());
  app.enableShutdownHooks();
  if (!config().isProduction || process.env.ENABLE_API_DOCS === 'true') {
    SwaggerModule.setup('api/docs', app, buildOpenApi(app), { jsonDocumentUrl: 'api/openapi.json' });
  }
}
