import type { PermissionCode } from "../constants/permissions.constants";
import { SetMetadata } from '@nestjs/common';
import { PERMISSIONS_KEY } from '../constants/app.constants';

/**
 * Attach required permission strings to a route or controller.
 * The PermissionsGuard will enforce that the authenticated user holds ALL listed permissions.
 *
 * @example
 * @RequirePermissions(Permission.CARS_CREATE)
 */
export const RequirePermissions = (first: PermissionCode, ...others: PermissionCode[]) =>
  SetMetadata(PERMISSIONS_KEY, [first, ...others]);

export const Authenticated = () => SetMetadata(PERMISSIONS_KEY, []);
