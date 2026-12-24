import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  DEFAULT_ROLE_PERMISSIONS,
  PermissionKey,
  RoleName,
} from '../constants/permissions.constant';
import { AuthenticatedUser } from '../decorators/auth.decorators';
import { PermissionsGuard } from './permissions.guard';

function createMockContext(
  user: AuthenticatedUser | undefined,
  overrides?: {
    headers?: Record<string, string>;
    query?: Record<string, string>;
    body?: Record<string, unknown>;
  },
): ExecutionContext {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => ({
        user,
        headers: overrides?.headers ?? {},
        query: overrides?.query ?? {},
        body: overrides?.body ?? {},
      }),
    }),
  } as unknown as ExecutionContext;
}

describe('PermissionsGuard (RBAC & tenant isolation)', () => {
  let reflector: Reflector;
  let guard: PermissionsGuard;

  beforeEach(() => {
    reflector = new Reflector();
    guard = new PermissionsGuard(reflector);
  });

  const makeUser = (role: RoleName, tenantId = 'tenant-1'): AuthenticatedUser => ({
    userId: 'user-1',
    tenantId,
    outletId: 'outlet-1',
    roleId: 'role-1',
    roleName: role,
    permissions: DEFAULT_ROLE_PERMISSIONS[role],
  });

  it('denies waiter from voiding a bill or giving discount', () => {
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValue([PermissionKey.VOID_BILL]);

    const ctx = createMockContext(makeUser(RoleName.WAITER));
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });

  it('denies cashier from managing outlets or editing menu', () => {
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValue([PermissionKey.EDIT_MENU]);

    const ctx = createMockContext(makeUser(RoleName.CASHIER));
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });

  it('denies kitchen staff from settling bills', () => {
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValue([PermissionKey.SETTLE_BILL]);

    const ctx = createMockContext(makeUser(RoleName.KITCHEN));
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });

  it('allows manager to void bill and manage stock', () => {
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValue([PermissionKey.VOID_BILL, PermissionKey.MANAGE_STOCK]);

    const ctx = createMockContext(makeUser(RoleName.MANAGER));
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('blocks cross-tenant access when x-tenant-id header mismatches JWT tenantId', () => {
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValue([PermissionKey.CREATE_ORDER]);

    const ctx = createMockContext(makeUser(RoleName.OWNER, 'tenant-A'), {
      headers: { 'x-tenant-id': 'tenant-B' },
    });
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });

  it('allows public/unannotated endpoints without required permissions', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);
    const ctx = createMockContext(undefined);
    expect(guard.canActivate(ctx)).toBe(true);
  });
});
