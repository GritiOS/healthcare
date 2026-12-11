import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiExtension } from '@nestjs/swagger';
import type { Permission } from '@hms/permissions';

export const REQUIRED_PERMISSION = 'hms:requiredPermission';

/**
 * Declares the permission an endpoint requires (ROLE_PERMISSION_MATRIX.md). Mandatory on every non-public route;
 * also published in OpenAPI as `x-permission` (API_DOCUMENTATION.md §9).
 */
export const RequirePermission = (permission: Permission) =>
  applyDecorators(SetMetadata(REQUIRED_PERMISSION, permission), ApiExtension('x-permission', permission));
