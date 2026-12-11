import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { v7 } from 'uuid';
import { RequestContextStore } from '../context/request-context';

const SAFE_REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** Assigns a request id (accepting a safe incoming one) and opens the request context for the call. */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const assigned = (req as Request & { id?: string }).id;
    const incoming = req.header('x-request-id');
    const requestId = assigned ?? (incoming && SAFE_REQUEST_ID.test(incoming) ? incoming : v7());
    (req as Request & { id: string }).id = requestId;
    res.setHeader('X-Request-Id', requestId);
    RequestContextStore.run(
      { requestId, ip: req.ip, userAgent: req.header('user-agent')?.slice(0, 300) },
      () => next(),
    );
  }
}
