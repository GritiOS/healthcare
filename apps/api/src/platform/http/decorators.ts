import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Request } from 'express';
import { Errors } from './app-error';

export const IS_PUBLIC = 'hms:isPublic';
/** Marks an endpoint as not requiring authentication (health checks only). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/**
 * Reads the optimistic-lock version from `If-Match` (`"3"` or `W/"3"`). Missing → 428 (API_DOCUMENTATION.md §8).
 */
export const IfMatchVersion = createParamDecorator((_data: unknown, ctx: ExecutionContext): number => {
  const header = ctx.switchToHttp().getRequest<Request>().header('if-match');
  if (!header) throw Errors.preconditionRequired('If-Match');
  const match = /^(?:W\/)?"?(\d{1,9})"?$/.exec(header.trim());
  if (!match) throw Errors.badRequest('If-Match must contain the resource version, for example "3".');
  return Number(match[1]);
});

/** Optional `If-Match` version; undefined when absent. */
export const OptionalIfMatchVersion = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): number | undefined => {
    const header = ctx.switchToHttp().getRequest<Request>().header('if-match');
    if (!header) return undefined;
    const match = /^(?:W\/)?"?(\d{1,9})"?$/.exec(header.trim());
    if (!match) throw Errors.badRequest('If-Match must contain the resource version, for example "3".');
    return Number(match[1]);
  },
);
