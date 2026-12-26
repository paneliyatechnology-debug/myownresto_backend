import { loginWhere, loginConflict } from '../login-id';
import {menuPrefix,restrictedMenus} from '../constants/feature-access';
import {PLAN_ENTITLEMENTS,blocked} from '../../growth/catalog';
import {
  BadRequestException,
  ConflictException, HttpException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { DataSource, IsNull, Repository } from 'typeorm';
import {
  DEFAULT_ROLE_PERMISSIONS,effectivePermissions,
  PermissionKey,
  RoleName,
} from '../constants/permissions.constant';
import { AuthenticatedUser } from '../decorators/auth.decorators';
import {
  CreateOutletDto,
  CreateStaffDto,
  PinLoginDto,
  PhonePinLoginDto,
  RefreshTokenDto,
  RegisterDeviceDto,
  RequestOtpDto,
  SignupDto,
  UpdatePermissionDto,UpdateRoleMenuDto,
  VerifyOtpDto,
  UpdateOutletDto,
  UpdateStaffDto,
} from '../dto/auth.dto';
import { DeviceEntity } from '../entities/device.entity';
import { OtpCodeEntity } from '../entities/otp-code.entity';
import { OutletEntity } from '../entities/outlet.entity';
import { PermissionEntity } from '../entities/permission.entity';
import { RefreshTokenEntity } from '../entities/refresh-token.entity';
import { RoleEntity } from '../entities/role.entity';
import { TenantEntity } from '../entities/tenant.entity';
import { UserEntity } from '../entities/user.entity';
import { AuditLogService } from './audit-log.service';

export interface AuthTokensResponse {
  accessToken: string;
  refreshToken: string;
  user: {
    id: string;
    tenantId: string;
    outletId: string;
    name: string;
    role: string;
    permissions: string[];
  };
}

@Injectable()
export class AuthService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly jwtService: JwtService,
    private readonly auditLogService: AuditLogService,
    @InjectRepository(TenantEntity)
    private readonly tenantRepo: Repository<TenantEntity>,
    @InjectRepository(OutletEntity)
    private readonly outletRepo: Repository<OutletEntity>,
    @InjectRepository(RoleEntity)
    private readonly roleRepo: Repository<RoleEntity>,
    @InjectRepository(PermissionEntity)
    private readonly permissionRepo: Repository<PermissionEntity>,
    @InjectRepository(UserEntity)
    private readonly userRepo: Repository<UserEntity>,
    @InjectRepository(DeviceEntity)
    private readonly deviceRepo: Repository<DeviceEntity>,
    @InjectRepository(RefreshTokenEntity)
    private readonly refreshTokenRepo: Repository<RefreshTokenEntity>,
    @InjectRepository(OtpCodeEntity)
    private readonly otpRepo: Repository<OtpCodeEntity>,
  ) {}

  async signup(dto: SignupDto): Promise<{
    tenant: TenantEntity;
    outlet: OutletEntity;
    tokens: AuthTokensResponse;
  }> {
    const existingTenant = await this.tenantRepo.findOne({
      where: { ownerPhone: dto.ownerPhone },
    });
    if (existingTenant) {
      throw new ConflictException('A business with this owner phone already exists');
    }

    const result = await this.dataSource.transaction(async (manager) => {
      // Serialise concurrent signups and treat local and +91 forms as one owner.
      const digits=dto.ownerPhone.replace(/^\+/,'');
      const phone=/^91[6-9]\d{9}$/.test(digits)?digits.slice(2):digits;
      const aliases=[phone,'+'+phone];
      if(/^[6-9]\d{9}$/.test(phone)) aliases.push('91'+phone,'+91'+phone);
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))',[phone]);
      if((await manager.query('SELECT 1 FROM tenants WHERE owner_phone=ANY($1::varchar[])',[aliases])).length)
        throw new ConflictException('A business with this owner phone already exists');
      const [plan]=await manager.query(`SELECT p.*, CASE WHEN enabled THEN days ELSE 0 END trial_days
        FROM saas_prices p CROSS JOIN saas_policy WHERE published AND plan_code=$1 FOR SHARE`,[dto.planCode]);
      if(!plan || plan[dto.billingCycle]!==dto.expectedAmount || plan.trial_days!==dto.trialDays)
        throw new ConflictException('Plan or trial changed. Refresh and choose your plan again.');
      const tenant = await manager.save(
        manager.create(TenantEntity, {
          businessName: dto.businessName,
          ownerName: dto.ownerName,
          ownerPhone: dto.ownerPhone,
          gstin: dto.gstin ?? null,
          isActive: true,
        }),
      );

      const outlet = await manager.save(
        manager.create(OutletEntity, {
          tenantId: tenant.id,
          name: dto.outletName,
          outletType: dto.outletType ?? 'dine_in',
          code: dto.outletCode,
          address: dto.outletAddress ?? null,
          phone: dto.ownerPhone,
          gstin: dto.gstin ?? null,
          isActive: true,
        }),
      );

      await manager.query(`INSERT INTO subscriptions(tenant_id,outlet_id,plan_code,billing_cycle,status,
        entitlements,requires_payment,starts_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,true,now(),now()+$7::int*interval '24 hours')`,
        [tenant.id,outlet.id,dto.planCode,dto.billingCycle,dto.trialDays?'trial':'pending',
          JSON.stringify(dto.trialDays?PLAN_ENTITLEMENTS[plan.base_tier]:[]),dto.trialDays]);
      let ownerRole: RoleEntity | null = null;
      for (const roleName of Object.values(RoleName)) {
        const role = await manager.save(
          manager.create(RoleEntity, {
            tenantId: tenant.id,
            outletId: outlet.id,
            name: roleName,
            description: `Default ${roleName} role`,
          }),
        );
        if (roleName === RoleName.OWNER) {
          ownerRole = role;
        }

        const allowed = new Set(DEFAULT_ROLE_PERMISSIONS[roleName]);
        const permEntities = Object.values(PermissionKey).map((key) =>
          manager.create(PermissionEntity, {
            tenantId: tenant.id,
            outletId: outlet.id,
            roleId: role.id,
            key,
            allowed: allowed.has(key),
          }),
        );
        await manager.save(permEntities);
      }

      const ownerUser = await manager.save(
        manager.create(UserEntity, {
          tenantId: tenant.id,
          outletId: outlet.id,
          roleId: ownerRole!.id,
          name: dto.ownerName,
          email: dto.email ?? null,
          phone: dto.ownerPhone,
          pinHash: await bcrypt.hash(dto.ownerPin, 10),
          isActive: true,
        }),
      );

      return { tenant, outlet, ownerUser, ownerRole: ownerRole! };
    }).catch(loginConflict);

    await this.auditLogService.record({
      tenantId: result.tenant.id,
      outletId: result.outlet.id,
      userId: result.ownerUser.id,
      action: 'tenant.signup',
      resource: 'tenant',
      resourceId: result.tenant.id,
      metadata: { businessName: dto.businessName, outletType: result.outlet.outletType },
    });

    const tokens = await this.issueTokens(
      result.ownerUser,
      result.ownerRole,
      DEFAULT_ROLE_PERMISSIONS[RoleName.OWNER],
      null,
    );

    return { tenant: result.tenant, outlet: result.outlet, tokens };
  }

  async requestOtp(dto: RequestOtpDto): Promise<{ message: string; devOtp?: string }> {
    const user = await this.userRepo.findOne({
      where: { phone: dto.phone, isActive: true },
    });
    if (!user) {
      throw new NotFoundException('No active user found for this phone number');
    }

    const code = crypto.randomInt(100000, 999999).toString();
    const codeHash = await bcrypt.hash(code, 10);
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

    await this.otpRepo.save(
      this.otpRepo.create({
        tenantId: user.tenantId,
        outletId: user.outletId,
        phone: dto.phone,
        codeHash,
        expiresAt,
      }),
    );

    await this.auditLogService.record({
      tenantId: user.tenantId,
      outletId: user.outletId,
      userId: user.id,
      action: 'auth.otp_requested',
      resource: 'user',
      resourceId: user.id,
    });

    return {
      message: 'OTP sent',
      ...(process.env.NODE_ENV !== 'production' ? { devOtp: code } : {}),
    };
  }

  async verifyOtp(dto: VerifyOtpDto): Promise<AuthTokensResponse> {
    const user = await this.userRepo.findOne({
      where: { phone: dto.phone, isActive: true },
    });
    if (!user) {
      throw new UnauthorizedException('Invalid phone or OTP');
    }

    const latestOtp = await this.otpRepo.findOne({
      where: {
        tenantId: user.tenantId,
        phone: dto.phone,
        consumedAt: IsNull(),
      },
      order: { createdAt: 'DESC' },
    });

    if (!latestOtp || latestOtp.expiresAt.getTime() < Date.now()) {
      throw new UnauthorizedException('OTP expired or not found');
    }

    const valid = await bcrypt.compare(dto.code, latestOtp.codeHash);
    if (!valid) {
      throw new UnauthorizedException('Invalid OTP code');
    }

    latestOtp.consumedAt = new Date();
    await this.otpRepo.save(latestOtp);

    const { role, permissions } = await this.loadRoleAndPermissions(
      user.tenantId,
      user.roleId,
    );

    await this.auditLogService.record({
      tenantId: user.tenantId,
      outletId: user.outletId,
      userId: user.id,
      deviceId: dto.deviceId ?? null,
      action: 'auth.otp_login',
      resource: 'user',
      resourceId: user.id,
    });

    return this.issueTokens(user, role, permissions, dto.deviceId ?? null);
  }

  async phonePinLogin(dto: PhonePinLoginDto): Promise<AuthTokensResponse> {
    const users = await this.userRepo.find({ select: ['id','tenantId','outletId'], where: loginWhere(dto.phone), take: 2 });
    if (users.length !== 1) throw new UnauthorizedException('Invalid staff credentials or account temporarily locked');
    const user = users[0];
    return this.pinLogin({ tenantId: user.tenantId, outletId: user.outletId, userId: user.id, pin: dto.pin });
  }

  async pinLogin(dto: PinLoginDto): Promise<AuthTokensResponse> {
    const recentFailures = await this.auditLogService.countRecentFailedPinAttempts(
      dto.tenantId,
      dto.userId,
      5 * 60 * 1000,
    );
    if (recentFailures >= 5) {
      throw new UnauthorizedException('Invalid staff credentials or account temporarily locked');
    }

    const user = await this.userRepo.findOne({
      where: {
        id: dto.userId,
        tenantId: dto.tenantId,
        outletId: dto.outletId,
        isActive: true,
      },
    });
    const match = user && user.pinHash ? await bcrypt.compare(dto.pin, user.pinHash) : false;
    if (!user || !match) {
      await this.auditLogService
        .record({
          tenantId: dto.tenantId,
          outletId: dto.outletId,
          userId: user?.id ?? null,
          deviceId: dto.deviceId ?? null,
          action: 'auth.pin_login_failed',
          resource: 'user',
          resourceId: dto.userId,
        })
        .catch(() => undefined);
      throw new UnauthorizedException('Invalid staff credentials');
    }

    const { role, permissions } = await this.loadRoleAndPermissions(
      user.tenantId,
      user.roleId,
    );

    await this.auditLogService.record({
      tenantId: user.tenantId,
      outletId: user.outletId,
      userId: user.id,
      deviceId: dto.deviceId ?? null,
      action: 'auth.pin_login',
      resource: 'user',
      resourceId: user.id,
    });

    return this.issueTokens(user, role, permissions, dto.deviceId ?? null);
  }

  // Bind one random client attempt to exactly one successor row. Storing the
  // successor in refresh_tokens keeps retry state transactional across restarts.
  private rotationId(token: string, attempt?: string): string | undefined {
    if (!attempt || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(attempt)) return;
    const bytes = crypto.createHmac('sha256', process.env.JWT_REFRESH_SECRET || 'change-me-refresh-secret-rasoios')
      .update('android-refresh:').update(token).update(':').update(attempt).digest();
    // RFC 9562 custom UUID (v8).
    bytes[6] = (bytes[6] & 15) | 128;
    bytes[8] = (bytes[8] & 63) | 128;
    const id = bytes.toString('hex', 0, 16);
    return [id.slice(0,8), id.slice(8,12), id.slice(12,16), id.slice(16,20), id.slice(20)].join('-');
  }

  async refreshTokens(dto: RefreshTokenDto, attempt?: string): Promise<AuthTokensResponse> {
    let decoded: { sub: string; tenantId: string; tokenId: string };
    try {
      decoded = await this.jwtService.verifyAsync(dto.refreshToken, {
        secret: process.env.JWT_REFRESH_SECRET || 'change-me-refresh-secret-rasoios',
      });
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const successor = this.rotationId(dto.refreshToken, attempt);
    const record = await this.refreshTokenRepo.findOne({
      where: {
        id: decoded.tokenId,
        tenantId: decoded.tenantId,
        userId: decoded.sub,
        ...(successor ? {} : { revokedAt: IsNull() }),
      },
    });
    if (!record || record.expiresAt.getTime() < Date.now()) {
      throw new UnauthorizedException('Refresh token revoked or expired');
    }

    const validHash = await bcrypt.compare(dto.refreshToken, record.tokenHash);
    if (!validHash) {
      throw new UnauthorizedException('Refresh token mismatch');
    }

    const user = await this.userRepo.findOne({
      where: { id: record.userId, tenantId: record.tenantId, isActive: true },
    });
    if (!user) {
      throw new UnauthorizedException('User inactive');
    }

    const { role, permissions } = await this.loadRoleAndPermissions(
      user.tenantId,
      user.roleId,
    );

    // Only one request can consume a token. Roll back revocation if issuing fails.
    return this.dataSource.transaction(async manager => {
      const repo = manager.getRepository(RefreshTokenEntity);
      const result = await repo.update({id:record.id, revokedAt:IsNull()}, {revokedAt:new Date()});
      if (result.affected === 1) {
        return this.issueTokens(user, role, permissions, record.deviceId, repo, record.id, successor);
      }
      if (successor) {
        const next = await repo.findOne({
          where: {id: successor, userId: user.id, tenantId: user.tenantId, revokedAt: IsNull()},
          lock: {mode: 'pessimistic_read'},
        });
        if (next && next.deviceId === record.deviceId && next.outletId === user.outletId &&
            next.expiresAt.getTime() > Date.now() && Date.now() - next.createdAt.getTime() < 86400000) {
          return this.issueTokens(user, role, permissions, record.deviceId, repo, undefined, successor, next);
        }
      }
      throw new UnauthorizedException('Refresh token already used');
    });
  }

  async logout(actor: AuthenticatedUser, refreshToken?: string): Promise<{ ok: true }> {
    if (refreshToken) {
      const decoded = await this.jwtService.verifyAsync<{sub:string;tenantId:string;tokenId:string}>(refreshToken, {
        secret: process.env.JWT_REFRESH_SECRET || 'change-me-refresh-secret-rasoios',
      }).catch(() => null);
      if (decoded?.tokenId && decoded.sub === actor.userId && decoded.tenantId === actor.tenantId) {
        await this.refreshTokenRepo.update({
          id:decoded.tokenId, tenantId:actor.tenantId, userId:actor.userId, revokedAt:IsNull(),
        }, {revokedAt:new Date()});
      }
    }

    await this.auditLogService.record({
      tenantId: actor.tenantId,
      outletId: actor.outletId,
      userId: actor.userId,
      deviceId: actor.deviceId ?? null,
      action: 'auth.logout',
      resource: 'user',
      resourceId: actor.userId,
    });

    return { ok: true };
  }

  async createOutlet(
    actor: AuthenticatedUser,
    dto: CreateOutletDto,
  ): Promise<OutletEntity> {
    const existing = await this.outletRepo.findOne({
      where: { tenantId: actor.tenantId, code: dto.code },
    });
    if (existing) {
      throw new ConflictException(`Outlet code ${dto.code} already exists`);
    }

    if (dto.brandId) {
      const rows = await this.dataSource.query('SELECT id FROM mo_brands WHERE tenant_id = $1 AND id = $2', [actor.tenantId, dto.brandId]);
      if (!rows.length) throw new BadRequestException('Select a brand belonging to this business');
    }
    const outlet = await this.outletRepo.save(
      this.outletRepo.create({
        brandId: dto.brandId || null,
        city: dto.city?.trim() || null,
        outletType: dto.outletType || 'dine_in',
        tenantId: actor.tenantId,
        name: dto.name,
        code: dto.code,
        address: dto.address ?? null,
        phone: dto.phone ?? null,
        gstin: dto.gstin ?? null,
        isActive: true,
      }),
    );

    await this.auditLogService.record({
      tenantId: actor.tenantId,
      outletId: outlet.id,
      userId: actor.userId,
      action: 'outlet.created',
      resource: 'outlet',
      resourceId: outlet.id,
      metadata: { code: dto.code, name: dto.name },
    });

    return outlet;
  }

  async listOutlets(tenantId: string) {
    return this.outletRepo.find({
      select: ['id', 'name', 'code', 'address', 'isActive', 'outletType'],
      where: { tenantId },
      order: { createdAt: 'ASC' },
    });
  }

  async updateOutlet(actor: AuthenticatedUser, outletId: string, dto: UpdateOutletDto): Promise<OutletEntity> {
    const outlet = await this.outletRepo.findOne({ where: { id: outletId, tenantId: actor.tenantId } });
    if (!outlet) throw new NotFoundException('Outlet not found');
    if (dto.isActive === false && actor.outletId === outletId) {
      throw new BadRequestException('Switch to another outlet before deactivating the current outlet');
    }
    if (dto.code && dto.code !== outlet.code) {
      const duplicate = await this.outletRepo.findOne({ where: { tenantId: actor.tenantId, code: dto.code } });
      if (duplicate) throw new ConflictException(`Outlet code ${dto.code} already exists`);
    }
    // Transformed DTOs include undefined fields. Preserve omitted outlet properties.
    Object.assign(outlet, Object.fromEntries(Object.entries(dto).filter(([, value]) => value !== undefined)));
    const saved = await this.outletRepo.save(outlet);
    await this.auditLogService.record({ tenantId: actor.tenantId, outletId: saved.id, userId: actor.userId, action: 'outlet.updated', resource: 'outlet', resourceId: saved.id, metadata: { ...dto } });
    return saved;
  }

  async deactivateOutlet(actor: AuthenticatedUser, outletId: string): Promise<{ id: string; deactivated: true }> {
    if (outletId === actor.outletId) throw new BadRequestException('Switch to another outlet before deactivating the current outlet');
    const outlet = await this.outletRepo.findOne({ where: { id: outletId, tenantId: actor.tenantId } });
    if (!outlet) throw new NotFoundException('Outlet not found');
    outlet.isActive = false;
    await this.outletRepo.save(outlet);
    await this.auditLogService.record({ tenantId: actor.tenantId, outletId: outlet.id, userId: actor.userId, action: 'outlet.deactivated', resource: 'outlet', resourceId: outlet.id });
    return { id: outlet.id, deactivated: true };
  }

  private async ensureDisplayRole(actor: AuthenticatedUser) {
    if (actor.roleName !== RoleName.OWNER) throw new ForbiddenException('Only owners can assign QR displays');
    await this.roleRepo.createQueryBuilder().insert().values({
      tenantId: actor.tenantId, name: RoleName.QR_DISPLAY, description: 'Read-only customer QR display',
    }).orIgnore().execute();
  }

  async createStaff(
    actor: AuthenticatedUser,
    dto: CreateStaffDto,
  ): Promise<Omit<UserEntity, 'pinHash'>> {
    if (dto.role === RoleName.OWNER || (dto.role === RoleName.MANAGER && actor.roleName !== RoleName.OWNER)) {
      throw new ForbiddenException('Only the owner may assign a manager role');
    }
    const outlet = await this.outletRepo.findOne({
      where: { id: dto.outletId, tenantId: actor.tenantId },
    });
    if (!outlet) {
      throw new NotFoundException('Outlet not found in your restaurant');
    }

    if (dto.role === RoleName.QR_DISPLAY) await this.ensureDisplayRole(actor);
    const role = await this.roleRepo.findOne({
      where: { tenantId: actor.tenantId, name: dto.role },
    });
    if (!role) {
      throw new BadRequestException(`Role ${dto.role} not configured for tenant`);
    }

    const user = await this.userRepo.save(
      this.userRepo.create({
        tenantId: actor.tenantId,
        outletId: outlet.id,
        roleId: role.id,
        name: dto.name,
        phone: dto.phone ?? null,
        email: dto.email ?? null,
        pinHash: await bcrypt.hash(dto.pin, 10),
        isActive: true,
      }),
    ).catch(loginConflict);

    await this.auditLogService.record({
      tenantId: actor.tenantId,
      outletId: outlet.id,
      userId: actor.userId,
      action: 'staff.created',
      resource: 'user',
      resourceId: user.id,
      metadata: { role: dto.role, name: dto.name },
    });

    const { pinHash: _pinHash, ...safeUser } = user;
    return safeUser;
  }

  async listStaff(tenantId: string) {
    const [users, roles] = await Promise.all([
      this.userRepo.find({
        select: ['id', 'name', 'phone', 'email', 'isActive', 'outletId', 'roleId'],
        where: { tenantId }, order: { createdAt: 'ASC' },
      }),
      this.roleRepo.find({ select: ['id', 'name'], where: { tenantId } }),
    ]);
    const names = new Map(roles.map((role) => [role.id, role.name]));
    return users.map(({ id, name, phone, email, isActive, outletId, roleId }) => ({
      id, name, phone, email, isActive, outletId, role: names.get(roleId) || null,
    }));
  }

  async updateStaff(actor: AuthenticatedUser, staffId: string, dto: UpdateStaffDto): Promise<Omit<UserEntity, 'pinHash'>> {
    const user = await this.userRepo.findOne({ where: { id: staffId, tenantId: actor.tenantId } });
    if (!user) throw new NotFoundException('Staff member not found');
    if (dto.role) {
      const currentRole = await this.roleRepo.findOne({ where: { id: user.roleId, tenantId: actor.tenantId } });
      if (!currentRole) throw new BadRequestException('Current role not found');
      if (dto.role !== currentRole.name && [dto.role,currentRole.name].includes(RoleName.QR_DISPLAY))
        throw new ForbiddenException('Create a separate QR display account.');
      if (dto.role !== currentRole.name && (user.id === actor.userId || currentRole.name === RoleName.OWNER || dto.role === RoleName.OWNER || (actor.roleName !== RoleName.OWNER && (currentRole.name === RoleName.MANAGER || dto.role === RoleName.MANAGER)))) {
        throw new ForbiddenException('You cannot change this staff role');
      }
    }
    if (dto.outletId) {
      const outlet = await this.outletRepo.findOne({ where: { id: dto.outletId, tenantId: actor.tenantId, isActive: true } });
      if (!outlet) throw new NotFoundException('Active outlet not found');
      user.outletId = outlet.id;
    }
    if (dto.role) {
      const role = await this.roleRepo.findOne({ where: { tenantId: actor.tenantId, name: dto.role } });
      if (!role) throw new BadRequestException(`Role ${dto.role} is not configured for this restaurant`);
      user.roleId = role.id;
    }
    if (dto.name !== undefined) user.name = dto.name;
    if (dto.email !== undefined && dto.email !== user.email) {
      if (actor.roleName !== RoleName.OWNER && user.id !== actor.userId) {
        const target = await this.roleRepo.findOne({ where: { id: user.roleId, tenantId: actor.tenantId } });
        if (!target || target.name === RoleName.OWNER || target.name === RoleName.MANAGER)
          throw new ForbiddenException('Only the owner can change this login email');
      }
      if (!dto.email && !(dto.phone ?? user.phone)) throw new BadRequestException('Keep at least one login method');
      user.email = dto.email;
    }
    if (dto.phone !== undefined) user.phone = dto.phone;
    if (dto.isActive !== undefined) user.isActive = dto.isActive;
    if (dto.pin) user.pinHash = await bcrypt.hash(dto.pin, 10);
    const saved = await this.userRepo.save(user).catch(loginConflict);
    await this.auditLogService.record({ tenantId: actor.tenantId, outletId: saved.outletId, userId: actor.userId, action: 'staff.updated', resource: 'user', resourceId: saved.id, metadata: { name: saved.name, role: dto.role, isActive: saved.isActive, pinReset: Boolean(dto.pin) } });
    const { pinHash: _pinHash, ...safeUser } = saved;
    return safeUser;
  }

  async deactivateStaff(actor: AuthenticatedUser, staffId: string): Promise<{ id: string; deactivated: true }> {
    if (staffId === actor.userId) throw new BadRequestException('You cannot deactivate your own account');
    const user = await this.userRepo.findOne({ where: { id: staffId, tenantId: actor.tenantId } });
    if (!user) throw new NotFoundException('Staff member not found');
    user.isActive = false;
    await this.userRepo.save(user);
    await this.auditLogService.record({ tenantId: actor.tenantId, outletId: user.outletId, userId: actor.userId, action: 'staff.deactivated', resource: 'user', resourceId: user.id });
    return { id: user.id, deactivated: true };
  }

  async registerDevice(
    actor: AuthenticatedUser,
    dto: RegisterDeviceDto,
  ): Promise<DeviceEntity> {
    const outlet = await this.outletRepo.findOne({
      where: { id: dto.outletId, tenantId: actor.tenantId },
    });
    if (!outlet) {
      throw new NotFoundException('Outlet not found in your restaurant');
    }

    let device = await this.deviceRepo.findOne({
      where: {
        tenantId: actor.tenantId,
        deviceFingerprint: dto.deviceFingerprint,
      },
    });

    if (device) {
      device.name = dto.name;
      device.outletId = outlet.id;
      device.platform = dto.platform ?? device.platform;
      device.lastSeenAt = new Date();
      device = await this.deviceRepo.save(device);
    } else {
      device = await this.deviceRepo.save(
        this.deviceRepo.create({
          tenantId: actor.tenantId,
          outletId: outlet.id,
          name: dto.name,
          deviceFingerprint: dto.deviceFingerprint,
          platform: dto.platform ?? 'pos',
          licenseState: 'trial',
          lastSeenAt: new Date(),
        }),
      );
    }

    await this.auditLogService.record({
      tenantId: actor.tenantId,
      outletId: outlet.id,
      userId: actor.userId,
      deviceId: device.id,
      action: 'device.registered',
      resource: 'device',
      resourceId: device.id,
      metadata: { platform: device.platform, licenseState: device.licenseState },
    });

    return device;
  }

  async getPermissionMatrix(tenantId: string) {
    const roles = await this.roleRepo.find({ where: { tenantId } });
    const permissions = await this.permissionRepo.find({ where: { tenantId } });
    return roles.filter(role=>role.name!==RoleName.QR_DISPLAY).map((role) => ({
      role: role.name,
      restrictedMenus: restrictedMenus(role.name,permissions.filter(p=>p.roleId===role.id)),
      permissions: effectivePermissions(permissions.filter(p=>p.roleId===role.id)),
    }));
  }

  async updateRoleMenu(actor:AuthenticatedUser,dto:UpdateRoleMenuDto) {
    if(actor.roleName!==RoleName.OWNER || dto.role===RoleName.OWNER || dto.role===RoleName.QR_DISPLAY)
      throw new ForbiddenException('Only the owner can configure staff menus');
    if(!actor.features?.includes(dto.feature))
      throw new ForbiddenException('This feature is not included in the current plan');
    const role=await this.roleRepo.findOne({where:{tenantId:actor.tenantId,name:dto.role}});
    if(!role)throw new NotFoundException('Role not found');
    await this.permissionRepo.upsert({
      tenantId:actor.tenantId,outletId:actor.outletId,roleId:role.id,
      key:menuPrefix+dto.feature,allowed:dto.allowed,
    },['tenantId','roleId','key']);
    await this.auditLogService.record({
      tenantId:actor.tenantId,outletId:actor.outletId,userId:actor.userId,
      action:'permission.menu.updated',resource:'role',resourceId:role.id,
      metadata:{role:dto.role,feature:dto.feature,allowed:dto.allowed},
    });
    return {feature:dto.feature,allowed:dto.allowed};
  }

  async updatePermission(actor: AuthenticatedUser, dto: UpdatePermissionDto) {
    if (dto.role === RoleName.QR_DISPLAY || dto.role === RoleName.OWNER || dto.role === actor.roleName ||
        (actor.roleName !== RoleName.OWNER && dto.role === RoleName.MANAGER) ||
        (dto.allowed && !actor.permissions.includes(dto.permission))) {
      throw new ForbiddenException('You cannot change this permission for that role');
    }
    const role = await this.roleRepo.findOne({
      where: { tenantId: actor.tenantId, name: dto.role },
    });
    if (!role) {
      throw new NotFoundException('Role not found');
    }

    let perm = await this.permissionRepo.findOne({
      where: { tenantId: actor.tenantId, roleId: role.id, key: dto.permission },
    });
    if (!perm) {
      perm = this.permissionRepo.create({
        tenantId: actor.tenantId,
        outletId: actor.outletId,
        roleId: role.id,
        key: dto.permission,
        allowed: dto.allowed,
      });
    } else {
      perm.allowed = dto.allowed;
    }
    await this.permissionRepo.save(perm);

    await this.auditLogService.record({
      tenantId: actor.tenantId,
      outletId: actor.outletId,
      userId: actor.userId,
      action: 'permission.updated',
      resource: 'permission',
      resourceId: perm.id,
      metadata: { role: dto.role, permission: dto.permission, allowed: dto.allowed },
    });

    return perm;
  }

  private async loadRoleAndPermissions(
    tenantId: string,
    roleId: string,
  ): Promise<{ role: RoleEntity; permissions: string[]; restrictedMenus:string[] }> {
    const role = await this.roleRepo.findOne({
      where: { id: roleId, tenantId },
    });
    if (!role) {
      throw new UnauthorizedException('Assigned role not found');
    }

    const perms = await this.permissionRepo.find({
      where: { tenantId, roleId: role.id },
    });

    return { role, permissions: effectivePermissions(perms),restrictedMenus:restrictedMenus(role.name,perms) };
  }

  async selectOutlet(actor: AuthenticatedUser, outletId: string) {
    if (!actor.permissions.includes(PermissionKey.MANAGE_OUTLETS) || typeof outletId !== 'string' ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(outletId)) {
      throw new ForbiddenException('Outlet access denied');
    }
    const outlet = await this.outletRepo.findOne({
      where: { id: outletId, tenantId: actor.tenantId, isActive: true },
      select: { id: true },
    });
    if (!outlet) throw new ForbiddenException('Outlet is unavailable');
    return { ...actor, outletId: outlet.id };
  }

  async resolveSession(claims: AuthenticatedUser, lookup: 'identity' | 'plan' | 'outlet' = 'identity'): Promise<AuthenticatedUser & { name: string }> {
    // One request-scoped lookup. Do not cache staff or tenant privileges between requests.
    const projection = lookup === 'plan' ? `,
        (SELECT json_build_object('requiresPayment', s.requires_payment, 'status', s.status,
            'expiresAt', s.expires_at, 'isTest', s.is_test, 'features', coalesce(s.entitlements, policy.free_features))
          FROM saas_policy policy LEFT JOIN subscriptions s ON s.tenant_id=u.tenant_id) AS plan`
      : lookup === 'outlet' ? `,
        (SELECT o.outlet_type FROM outlets o WHERE o.id=u.outlet_id AND o.tenant_id=u.tenant_id) AS "outletType"`
      : '';
    const [current] = await this.dataSource.query(`
      SELECT u.name, u.outlet_id AS "outletId", r.id AS "roleId", r.name AS "roleName",
        coalesce(json_agg(json_build_object('key',p.key,'allowed',p.allowed) ORDER BY p.key)
          FILTER (WHERE p.id IS NOT NULL),'[]') AS grants${projection}
      FROM users u JOIN tenants t ON t.id=u.tenant_id AND t.is_active
      JOIN roles r ON r.id=u.role_id AND r.tenant_id=u.tenant_id
      LEFT JOIN permissions p ON p.tenant_id=u.tenant_id AND p.role_id=r.id
      WHERE u.id=$1 AND u.tenant_id=$2 AND u.is_active
      GROUP BY u.id,r.id`, [claims.userId,claims.tenantId]);
    if (!current) throw new UnauthorizedException('Account is inactive or unavailable');
    const {grants,plan,...identity} = current;
    if (lookup === 'plan') {
      if (!Array.isArray(plan?.features)) throw new ForbiddenException('Plan unavailable');
      if (plan.requiresPayment && blocked({...plan, expiresAt: plan.expiresAt ? new Date(plan.expiresAt) : null})) {
        throw new HttpException('Licence expired or payment required. Ask your owner to renew.', 402);
      }
      identity.features = plan.features;
    }
    return {...claims,...identity,permissions:effectivePermissions(grants),restrictedMenus:restrictedMenus(current.roleName,grants)};
  }

  private async issueTokens(
    user: UserEntity,
    role: RoleEntity,
    permissions: string[],
    deviceId: string | null,
    tokens = this.refreshTokenRepo,
    previousSession?:string,
    successor?: string,
    replay?: RefreshTokenEntity,
  ): Promise<AuthTokensResponse> {
    if (await tokens.manager.getRepository(TenantEntity).findOne({where:{id:user.tenantId,isActive:false},select:{id:true}})) throw new UnauthorizedException('Business suspended');
    const tokenId = successor ?? crypto.randomUUID();
    const accessPayload = {
      ...(role.name === RoleName.QR_DISPLAY ? {roleName:RoleName.QR_DISPLAY} : {}),
      sessionId:tokenId,
      userId: user.id,
      tenantId: user.tenantId,
      outletId: user.outletId,
      deviceId,
    };

    const accessToken = await this.jwtService.signAsync(accessPayload, {
      secret: process.env.JWT_ACCESS_SECRET || 'change-me-access-secret-rasoios',
      expiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
    });

    // Recreate the original signed refresh token without extending its lifetime.
    const createdAt = replay?.createdAt ?? new Date();
    const iat = Math.floor(createdAt.getTime() / 1000);
    const refreshToken = await this.jwtService.signAsync(
      { sub: user.id, tenantId: user.tenantId, tokenId, iat },
      {
        secret: process.env.JWT_REFRESH_SECRET || 'change-me-refresh-secret-rasoios',
        expiresIn: replay ? Math.floor(replay.expiresAt.getTime() / 1000) - iat
          : process.env.JWT_REFRESH_EXPIRES_IN || '30d',
      },
    );
    if (!replay) {
      const {exp} = this.jwtService.decode<{exp:number}>(refreshToken);
      await tokens.insert({
        id:tokenId, tenantId:user.tenantId, outletId:user.outletId, userId:user.id, deviceId, createdAt,
        tokenHash:await bcrypt.hash(refreshToken,10), expiresAt:new Date(exp * 1000),
      });
    }

    if(previousSession) await tokens.query(
      'UPDATE staff_push SET refresh_id=$1 WHERE refresh_id=$2 AND tenant_id=$3 AND user_id=$4',
      [tokenId,previousSession,user.tenantId,user.id]);
    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        tenantId: user.tenantId,
        outletId: user.outletId,
        name: user.name,
        role: role.name,
        permissions,
      },
    };
  }
}
