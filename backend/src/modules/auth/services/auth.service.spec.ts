import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { DataSource } from 'typeorm';
import { PermissionKey, RoleName } from '../constants/permissions.constant';
import { AuditLogService } from './audit-log.service';
import { AuthService } from './auth.service';

const mockRepo = () => ({
  findOne: jest.fn(),
  insert: jest.fn(),
  find: jest.fn(),
  create: jest.fn((v) => v),
  save: jest.fn(async (v) => ({ id: 'generated-id', ...v })),
});

describe('AuthService (Module 4.1)', () => {
  let service: AuthService;
  const sessionQuery = jest.fn();
  let tenantRepo: ReturnType<typeof mockRepo>;
  let outletRepo: ReturnType<typeof mockRepo>;
  let roleRepo: ReturnType<typeof mockRepo>;
  let permissionRepo: ReturnType<typeof mockRepo>;
  let userRepo: ReturnType<typeof mockRepo>;
  let deviceRepo: ReturnType<typeof mockRepo>;
  let refreshTokenRepo: ReturnType<typeof mockRepo>;
  let otpRepo: ReturnType<typeof mockRepo>;
  let auditEvents: Array<{ tenantId: string; resource: string; resourceId?: string | null; action: string; createdAt: Date }>;
  let auditLogService: { record: jest.Mock; countRecentFailedPinAttempts: jest.Mock };
  let jwtService: JwtService;

  beforeEach(() => {
    sessionQuery.mockClear();
    tenantRepo = mockRepo();
    outletRepo = mockRepo();
    roleRepo = mockRepo();
    permissionRepo = mockRepo();
    userRepo = mockRepo();
    deviceRepo = mockRepo();
    refreshTokenRepo = Object.assign(mockRepo(), {manager:{getRepository:()=>tenantRepo}});
    otpRepo = mockRepo();
    auditEvents = [];
    auditLogService = {
      record: jest.fn(async (input) => {
        auditEvents.unshift({ ...input, createdAt: new Date() });
        return {};
      }),
      countRecentFailedPinAttempts: jest.fn(async (tenantId: string, userId: string, windowMs = 300000) => {
        const cutoff = Date.now() - windowMs;
        let count = 0;
        for (const ev of auditEvents) {
          if (ev.tenantId !== tenantId || ev.resource !== 'user' || ev.resourceId !== userId) continue;
          if (ev.createdAt.getTime() < cutoff) break;
          if (ev.action === 'auth.pin_login') break;
          if (ev.action === 'auth.pin_login_failed') count += 1;
        }
        return count;
      }),
    };
    jwtService = new JwtService({});

    service = new AuthService(
      {query:sessionQuery} as unknown as DataSource,
      jwtService,
      auditLogService as unknown as AuditLogService,
      tenantRepo as any,
      outletRepo as any,
      roleRepo as any,
      permissionRepo as any,
      userRepo as any,
      deviceRepo as any,
      refreshTokenRepo as any,
      otpRepo as any,
    );
  });

  it('rejects duplicate restaurant signup with same ownerPhone', async () => {
    tenantRepo.findOne.mockResolvedValue({ id: 'existing-tenant' });

    await expect(
      service.signup({
        planCode:'pro',billingCycle:'monthly',expectedAmount:49900,trialDays:7,
        businessName: 'Spice Garden',
        ownerName: 'Aarav',
        ownerPhone: '+919876543210',
        outletName: 'Main',
        outletCode: 'MAIN',
        ownerPin: '1111',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('resolves a unique active phone to the existing protected PIN login', async () => {
    userRepo.find.mockResolvedValue([{ id: 'user-1', tenantId: 'tenant-1', outletId: 'outlet-1' }]);
    const login = jest.spyOn(service, 'pinLogin').mockResolvedValue({ accessToken: 'token', refreshToken: 'refresh', user: {} as any });
    await service.phonePinLogin({ phone: '+919876543210', pin: '1234' });
    expect(login).toHaveBeenCalledWith({ userId: 'user-1', tenantId: 'tenant-1', outletId: 'outlet-1', pin: '1234' });
  });

  it('rejects ambiguous phone numbers without trying a PIN for another restaurant', async () => {
    userRepo.find.mockResolvedValue([{ id: 'user-1' }, { id: 'user-2' }]);
    const login = jest.spyOn(service, 'pinLogin');
    await expect(service.phonePinLogin({ phone: '+919876543210', pin: '1234' })).rejects.toThrow(UnauthorizedException);
    expect(login).not.toHaveBeenCalled();
  });

  it('updates staff role using the restaurant role regardless of outlet', async () => {
    userRepo.findOne.mockResolvedValue({ id: 'staff-1', tenantId: 'tenant-1', outletId: 'outlet-2', roleId: 'old', name: 'Staff' });
    roleRepo.findOne.mockResolvedValueOnce({ id: 'old', name: RoleName.CASHIER }).mockResolvedValueOnce({ id: 'new', name: RoleName.KITCHEN });
    const actor = { userId: 'owner-1', tenantId: 'tenant-1', outletId: 'outlet-1', roleName: RoleName.OWNER, permissions: [] } as any;
    await service.updateStaff(actor, 'staff-1', { role: RoleName.KITCHEN });
    expect(roleRepo.findOne).toHaveBeenLastCalledWith({ where: { tenantId: 'tenant-1', name: RoleName.KITCHEN } });
    expect(userRepo.save).toHaveBeenCalledWith(expect.objectContaining({ roleId: 'new' }));
  });

  it('prevents a manager from granting the owner role', async () => {
    userRepo.findOne.mockResolvedValue({ id: 'staff-1', tenantId: 'tenant-1', outletId: 'outlet-1', roleId: 'old' });
    roleRepo.findOne.mockResolvedValue({ id: 'old', name: RoleName.CASHIER });
    const actor = { userId: 'manager-1', tenantId: 'tenant-1', outletId: 'outlet-1', roleName: RoleName.MANAGER, permissions: [] } as any;
    await expect(service.updateStaff(actor, 'staff-1', { role: RoleName.OWNER })).rejects.toThrow('You cannot change this staff role');
    expect(userRepo.save).not.toHaveBeenCalled();
  });

  it('resolves current role and permissions instead of trusting old token claims', async () => {
    sessionQuery.mockResolvedValueOnce([{
      roleName:RoleName.WAITER, roleId:'waiter-role', outletId:'outlet-2', name:'Staff',
      grants:[{key:PermissionKey.CREATE_ORDER,allowed:true},{key:PermissionKey.MANAGE_BOOKINGS,allowed:false}],
    }]);
    const current = await service.resolveSession({ userId: 'staff-1', tenantId: 'tenant-1', outletId: 'outlet-1', roleId: 'old', roleName: RoleName.MANAGER, permissions: [PermissionKey.MANAGE_STAFF] });
    expect(current).toMatchObject({ roleName: RoleName.WAITER, outletId: 'outlet-2', permissions: [PermissionKey.CREATE_ORDER] });
  });

  it('checks plan and permissions in one query and reads a fresh expiry on the next request', async () => {
    const claims = { userId:'staff', tenantId:'hotel' } as any;
    const plan = { features:['pos'], status:'active', requiresPayment:true };
    const account = { grants:[], roleName:'waiter', plan };
    sessionQuery.mockResolvedValueOnce([account]).mockResolvedValueOnce([
      { ...account, plan:{ ...plan, expiresAt:'2000-01-01T00:00:00Z' } },
    ]);
    const active = await service.resolveSession(claims, 'plan');
    expect(active.features).toEqual(['pos']);
    expect(active).not.toHaveProperty('plan');
    expect(sessionQuery).toHaveBeenCalledTimes(1);
    await expect(service.resolveSession(claims, 'plan')).rejects.toMatchObject({ status:402 });
    expect(sessionQuery).toHaveBeenCalledTimes(2);
  });

  it('recovers a lost rotation response only for the original attempt and active successor', async () => {
    userRepo.findOne.mockResolvedValue({
      id: 'user', tenantId: 'tenant', outletId: 'outlet', roleId: 'role',
      name: 'Staff', pinHash: await bcrypt.hash('3333', 4), isActive: true,
    });
    roleRepo.findOne.mockResolvedValue({ id: 'role', tenantId: 'tenant', name: RoleName.CASHIER });
    permissionRepo.find.mockResolvedValue([]);
    const { refreshToken } = await service.pinLogin({
      tenantId: 'tenant', outletId: 'outlet', userId: 'user', pin: '3333',
    });
    const parent = refreshTokenRepo.insert.mock.calls[0][0];
    refreshTokenRepo.findOne.mockResolvedValue(parent);
    const repo = {
      ...refreshTokenRepo, query: jest.fn(),
      update: jest.fn().mockResolvedValueOnce({affected: 1}).mockResolvedValue({affected: 0}),
      findOne: jest.fn(),
    };
    Object.assign(service['dataSource'], {
      transaction: (run: (manager: unknown) => unknown) => run({getRepository: () => repo}),
    });
    const key = '99d95570-8475-4633-b866-7dcbda67cbeb';
    const first = await service.refreshTokens({refreshToken}, key);
    const child = repo.insert.mock.calls[1][0];
    repo.findOne.mockImplementation(({where}) => where.id === child.id ? child : null);
    const retry = await service.refreshTokens({refreshToken}, key);
    expect(retry.refreshToken).toBe(first.refreshToken);
    expect(repo.insert).toHaveBeenCalledTimes(2);
    expect(repo.query).toHaveBeenCalledTimes(1);
    await expect(service.refreshTokens({refreshToken}, key.replace('99d', '88d'))).rejects.toThrow(UnauthorizedException);
    await expect(service.refreshTokens({refreshToken})).rejects.toThrow(UnauthorizedException);
    repo.findOne.mockResolvedValue(null);
    await expect(service.refreshTokens({refreshToken}, key)).rejects.toThrow(UnauthorizedException);
  });

  it('allows staff PIN login and issues JWT access & refresh tokens', async () => {
    const pinHash = await bcrypt.hash('3333', 10);
    userRepo.findOne.mockResolvedValue({
      id: 'user-cashier',
      tenantId: 'tenant-1',
      outletId: 'outlet-1',
      roleId: 'role-cashier',
      name: 'Rohan',
      pinHash,
      isActive: true,
    });
    roleRepo.findOne.mockResolvedValue({
      id: 'role-cashier',
      tenantId: 'tenant-1',
      name: RoleName.CASHIER,
    });
    permissionRepo.find.mockResolvedValue([
      { key: PermissionKey.CREATE_ORDER, allowed: true },
      { key: PermissionKey.SETTLE_BILL, allowed: true },
    ]);

    const res = await service.pinLogin({
      tenantId: 'tenant-1',
      outletId: 'outlet-1',
      userId: 'user-cashier',
      pin: '3333',
    });

    expect(res.accessToken).toBeTruthy();
    expect(res.refreshToken).toBeTruthy();
    const {exp,tokenId}=jwtService.decode(res.refreshToken);
    expect(refreshTokenRepo.insert).toHaveBeenCalledWith(expect.objectContaining({id:tokenId,expiresAt:new Date(exp*1000)}));
    expect(refreshTokenRepo.save).not.toHaveBeenCalled();
    expect(res.user.role).toBe(RoleName.CASHIER);
    expect(res.user.permissions).toContain(PermissionKey.SETTLE_BILL);
    expect(auditLogService.record).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-1',
        action: 'auth.pin_login',
      }),
    );
  });

  it('rejects wrong staff PIN with UnauthorizedException', async () => {
    const pinHash = await bcrypt.hash('3333', 10);
    userRepo.findOne.mockResolvedValue({
      id: 'user-cashier',
      tenantId: 'tenant-1',
      outletId: 'outlet-1',
      roleId: 'role-cashier',
      pinHash,
      isActive: true,
    });

    await expect(
      service.pinLogin({
        tenantId: 'tenant-1',
        outletId: 'outlet-1',
        userId: 'user-cashier',
        pin: '9999',
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('locks out staff PIN login after 5 failed attempts and records failed audit logs', async () => {
    const pinHash = await bcrypt.hash('3333', 10);
    userRepo.findOne.mockResolvedValue({
      id: 'user-lock',
      tenantId: 'tenant-1',
      outletId: 'outlet-1',
      roleId: 'role-cashier',
      pinHash,
      isActive: true,
    });

    for (let i = 0; i < 5; i += 1) {
      await expect(
        service.pinLogin({
          tenantId: 'tenant-1',
          outletId: 'outlet-1',
          userId: 'user-lock',
          pin: '0000',
        }),
      ).rejects.toThrow(UnauthorizedException);
    }

    expect(auditLogService.record).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-1',
        action: 'auth.pin_login_failed',
        resourceId: 'user-lock',
      }),
    );

    // Even the correct PIN is rejected while locked out
    await expect(
      service.pinLogin({
        tenantId: 'tenant-1',
        outletId: 'outlet-1',
        userId: 'user-lock',
        pin: '3333',
      }),
    ).rejects.toThrow(/locked/i);

    // Simulating a second backend instance / restart sharing audit_logs still enforces lockout
    const secondInstance = new AuthService(
      {} as DataSource,
      jwtService,
      auditLogService as unknown as AuditLogService,
      tenantRepo as any,
      outletRepo as any,
      roleRepo as any,
      permissionRepo as any,
      userRepo as any,
      deviceRepo as any,
      refreshTokenRepo as any,
      otpRepo as any,
    );
    await expect(
      secondInstance.pinLogin({
        tenantId: 'tenant-1',
        outletId: 'outlet-1',
        userId: 'user-lock',
        pin: '3333',
      }),
    ).rejects.toThrow(/locked/i);

    // Expiring the 5-minute window resets lockout cleanly
    for (const ev of auditEvents) {
      ev.createdAt = new Date(Date.now() - 6 * 60 * 1000);
    }
    roleRepo.findOne.mockResolvedValue({ id: 'role-cashier', name: RoleName.CASHIER });
    permissionRepo.find.mockResolvedValue([{ key: PermissionKey.CREATE_ORDER, allowed: true }]);

    const okRes = await secondInstance.pinLogin({
      tenantId: 'tenant-1',
      outletId: 'outlet-1',
      userId: 'user-lock',
      pin: '3333',
    });
    expect(okRes.accessToken).toBeDefined();
  });

  it('registers a POS device scoped to tenant and outlet and writes audit log', async () => {
    outletRepo.findOne.mockResolvedValue({ id: 'outlet-1', tenantId: 'tenant-1' });
    deviceRepo.findOne.mockResolvedValue(null);

    const device = await service.registerDevice(
      {
        userId: 'user-1',
        tenantId: 'tenant-1',
        outletId: 'outlet-1',
        roleId: 'role-owner',
        roleName: RoleName.OWNER,
        permissions: [PermissionKey.MANAGE_DEVICES],
      },
      {
        outletId: 'outlet-1',
        name: 'Counter 1',
        deviceFingerprint: 'HW-001',
        platform: 'pos',
      },
    );

    expect(device.tenantId).toBe('tenant-1');
    expect(device.outletId).toBe('outlet-1');
    expect(device.licenseState).toBe('trial');
    expect(auditLogService.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'device.registered',
        resource: 'device',
      }),
    );
  });
});
