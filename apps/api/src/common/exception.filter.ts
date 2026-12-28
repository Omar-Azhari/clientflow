import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { pgConstraint, pgErrorCode } from './errors';

interface ErrorBody {
  code: string;
  message: string;
  details?: unknown;
  requestId?: string;
}

/**
 * Turns every thrown error into the documented error shape. Unknown errors are
 * logged with the request id and returned as a generic 500 so stack traces,
 * SQL and internal identifiers never reach the client.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request & { id?: string }>();
    const requestId = (req?.id as string | undefined) ?? undefined;

    const { status, body } = this.describe(exception);
    if (status >= 500) {
      this.logger.error({ err: exception, requestId }, 'Unhandled error');
    }
    if (res.headersSent) return;
    res.status(status).json({ error: { ...body, requestId } });
  }

  private describe(exception: unknown): { status: number; body: ErrorBody } {
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const response = exception.getResponse() as
        string | { code?: string; message?: unknown; details?: unknown };
      if (typeof response === 'object' && response && typeof response.code === 'string') {
        return {
          status,
          body: { code: response.code, message: String(response.message ?? ''), details: response.details },
        };
      }
      const message =
        typeof response === 'string'
          ? response
          : Array.isArray(response?.message)
            ? response.message.join('; ')
            : String(response?.message ?? exception.message);
      const code =
        status === 404
          ? 'NOT_FOUND'
          : status === 429
            ? 'RATE_LIMITED'
            : status === 413
              ? 'PAYLOAD_TOO_LARGE'
              : status === 403
                ? 'FORBIDDEN'
                : status === 401
                  ? 'UNAUTHENTICATED'
                  : 'BAD_REQUEST';
      return {
        status,
        body: { code, message: status === 429 ? 'Too many requests. Try again shortly.' : message },
      };
    }

    // Body parser errors (malformed JSON, oversize payloads) are plain errors with a status.
    const raw = exception as { status?: number; type?: string };
    if (raw?.type === 'entity.too.large') {
      return { status: 413, body: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' } };
    }
    if (raw?.type === 'entity.parse.failed') {
      return { status: 400, body: { code: 'MALFORMED_JSON', message: 'Request body is not valid JSON' } };
    }

    const code = pgErrorCode(exception);
    if (code === '23P01') {
      return {
        status: HttpStatus.CONFLICT,
        body: { code: 'BOOKING_CONFLICT', message: 'That time overlaps another booking for this resource.' },
      };
    }
    if (code === '23505') {
      return {
        status: HttpStatus.CONFLICT,
        body: {
          code: 'DUPLICATE',
          message: 'That record already exists.',
          details: { constraint: pgConstraint(exception) },
        },
      };
    }
    if (code === '23503') {
      return {
        status: HttpStatus.BAD_REQUEST,
        body: { code: 'INVALID_REFERENCE', message: 'A referenced record does not exist.' },
      };
    }
    if (code === '22P02' || code === '22007' || code === '22008') {
      return {
        status: HttpStatus.BAD_REQUEST,
        body: { code: 'INVALID_INPUT', message: 'A value had the wrong format.' },
      };
    }
    if (code === '40001' || code === '40P01') {
      return {
        status: HttpStatus.CONFLICT,
        body: { code: 'RETRY', message: 'Another change happened at the same time. Please try again.' },
      };
    }
    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      body: { code: 'INTERNAL', message: 'Something went wrong on our side. The error has been logged.' },
    };
  }
}
