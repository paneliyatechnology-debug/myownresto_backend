import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthenticatedUser, PERMISSIONS_KEY } from '../decorators/auth.decorators';
import { PermissionKey } from '../constants/permissions.constant';

/**
 * Enforces server-side RBAC permissions and cross-tenant isolation.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<PermissionKey[]>(
      PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );

    const request = context.switchToHttp().getRequest();
    const user: AuthenticatedUser | undefined = request.user;

    // If no permissions metadata is attached, allow (JwtAuthGuard handles auth).
    if (!required || required.length === 0) {
      return true;
    }

    if (!user || !user.tenantId) {
      throw new ForbiddenException('Missing authenticated tenant context');
    }

    // Reject explicit cross-tenant tampering in headers/query/body if provided.
    const requestedTenantId =
      request.headers?.['x-tenant-id'] ??
      request.query?.tenantId ??
      request.body?.tenantId;
    if (requestedTenantId && requestedTenantId !== user.tenantId) {
      throw new ForbiddenException('Cross-tenant access denied');
    }

    const userPermissions = new Set(user.permissions || []);
    const missing = required.filter((perm) => !userPermissions.has(perm));
    if (missing.length > 0) {
      throw new ForbiddenException(
        `Missing required permission(s): ${missing.join(', ')}`,
      );
    }

    return true;
  }
}
