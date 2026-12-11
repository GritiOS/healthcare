import type { ProblemType } from '@hms/contracts';

export interface FieldError {
  field: string;
  code: string;
  message: string;
}

const STATUS: Record<ProblemType, number> = {
  'bad-request': 400,
  unauthenticated: 401,
  'permission-denied': 403,
  'entitlement-required': 403,
  'tenant-inactive': 403,
  'subscription-restricted': 403,
  'not-found': 404,
  conflict: 409,
  'invalid-state-transition': 409,
  'limit-exceeded': 409,
  'version-mismatch': 412,
  'validation-failed': 422,
  'precondition-required': 428,
  'rate-limited': 429,
  'internal-error': 500,
};

const TITLES: Record<ProblemType, string> = {
  'bad-request': 'Bad request',
  unauthenticated: 'Authentication required',
  'permission-denied': 'Permission denied',
  'entitlement-required': 'Not included in subscription',
  'tenant-inactive': 'Organization is not active',
  'subscription-restricted': 'Subscription is read-only',
  'not-found': 'Not found',
  conflict: 'Conflict',
  'invalid-state-transition': 'Action not allowed in the current state',
  'limit-exceeded': 'Limit reached',
  'version-mismatch': 'Resource was changed by someone else',
  'validation-failed': 'Validation failed',
  'precondition-required': 'Precondition required',
  'rate-limited': 'Too many requests',
  'internal-error': 'Internal error',
};

/** Domain/application error rendered as RFC 9457 problem details by the global filter. */
export class AppError extends Error {
  readonly status: number;
  readonly title: string;

  constructor(
    readonly type: ProblemType,
    readonly detail?: string,
    readonly errors?: FieldError[],
    readonly extensions?: Record<string, unknown>,
  ) {
    super(detail ?? TITLES[type]);
    this.status = STATUS[type];
    this.title = TITLES[type];
  }
}

export const Errors = {
  notFound: (what = 'Resource') => new AppError('not-found', `${what} not found.`),
  conflict: (detail: string, extensions?: Record<string, unknown>) =>
    new AppError('conflict', detail, undefined, extensions),
  invalidTransition: (detail: string) => new AppError('invalid-state-transition', detail),
  limitExceeded: (metric: string, limit: number, current: number) =>
    new AppError('limit-exceeded', `The ${metric} limit of ${limit} has been reached.`, undefined, {
      metric,
      limit,
      current,
    }),
  entitlementRequired: (feature: string) =>
    new AppError('entitlement-required', 'This feature is not included in the subscription.', undefined, {
      feature,
    }),
  versionMismatch: () => new AppError('version-mismatch', 'Reload the resource and try again.'),
  preconditionRequired: (header: string) =>
    new AppError('precondition-required', `The ${header} header is required.`),
  validation: (errors: FieldError[], detail = 'One or more fields are invalid.') =>
    new AppError('validation-failed', detail, errors),
  unauthenticated: () => new AppError('unauthenticated'),
  permissionDenied: () => new AppError('permission-denied', 'You do not have permission for this action.'),
  tenantInactive: () => new AppError('tenant-inactive', 'This organization is not available.'),
  subscriptionRestricted: (status: string) =>
    new AppError(
      'subscription-restricted',
      'The subscription is read-only. Records can be viewed but not created or changed until the subscription is renewed.',
      undefined,
      { subscriptionStatus: status },
    ),
  badRequest: (detail: string) => new AppError('bad-request', detail),
};
