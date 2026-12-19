import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Problem, ProblemType } from '@hms/contracts';
import type { Request, Response } from 'express';
import { unwrapPgError, PG } from '../database/pg-errors';
import { RequestContextStore } from '../context/request-context';
import { AppError } from './app-error';

const HTTP_TO_TYPE: Record<number, ProblemType> = {
  400: 'bad-request',
  401: 'unauthenticated',
  403: 'permission-denied',
  404: 'not-found',
  409: 'conflict',
  412: 'version-mismatch',
  413: 'bad-request',
  415: 'bad-request',
  422: 'validation-failed',
  428: 'precondition-required',
  429: 'rate-limited',
};

/** Maps every error to RFC 9457 problem details without leaking internals (API_DOCUMENTATION.md §7). */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('ProblemFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const appError = this.toAppError(exception);
    const problem: Problem & Record<string, unknown> = {
      type: `/problems/${appError.type}`,
      title: appError.title,
      status: appError.status,
      detail: appError.detail,
      instance: req.path,
      requestId: RequestContextStore.get()?.requestId,
      ...(appError.errors ? { errors: appError.errors } : {}),
      ...(appError.extensions ?? {}),
    };
    if (appError.status >= 500) {
      this.logger.error({ err: exception, requestId: problem.requestId }, 'Unhandled error');
    }
    const retryAfter = appError.extensions?.['retryAfter'];
    if (appError.status === 429 && typeof retryAfter === 'number')
      res.setHeader('Retry-After', String(retryAfter));
    res.status(appError.status).type('application/problem+json').json(problem);
  }

  private toAppError(exception: unknown): AppError {
    if (exception instanceof AppError) return exception;
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      // Multer's upload size limit (FileInterceptor) is a field error for the user, not a transport error.
      if (status === 413 && exception.message === 'File too large')
        return new AppError('validation-failed', 'One or more fields are invalid.', [
          { field: 'file', code: 'too_large', message: 'The file is too large.' },
        ]);
      const type = HTTP_TO_TYPE[status] ?? (status >= 500 ? 'internal-error' : 'bad-request');
      const detail = status === 404 ? 'Not found.' : status < 500 ? exception.message : undefined;
      return new AppError(type, detail);
    }
    const pg = unwrapPgError(exception);
    if (pg) {
      if (pg.code === PG.UNIQUE_VIOLATION)
        return new AppError('conflict', 'A record with the same unique value already exists.');
      if (pg.code === PG.FOREIGN_KEY_VIOLATION)
        return new AppError('validation-failed', 'A referenced record does not exist.');
      if (pg.code === PG.CHECK_VIOLATION)
        return new AppError('validation-failed', 'A value violates a data rule.');
      if (pg.code === PG.RAISE_EXCEPTION && pg.hint === 'immutable_record')
        return new AppError('invalid-state-transition', 'Finalized records cannot be changed.');
    }
    return new AppError('internal-error');
  }
}
