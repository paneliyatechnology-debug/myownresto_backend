import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { PermissionKey } from '../constants/permissions.constant';

export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

export const PERMISSIONS_KEY = 'requiredPermissions';
export const RequirePermissions = (...permissions: PermissionKey[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions);

export interface AuthenticatedUser {
  userId: string;
  sessionId?: string;
  tenantId: string;
  outletId: string;
  outletType?: string;
  roleId: string;
  roleName: string;
  restrictedMenus?:string[];
  features?:string[];
  permissions: string[];
  deviceId?: string | null;
  name?: string;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedUser => {
    const request = ctx.switchToHttp().getRequest();
    return request.user;
  },
);
