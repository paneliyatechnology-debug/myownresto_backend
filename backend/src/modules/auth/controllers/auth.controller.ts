import { Headers, Body, Controller, Delete, Get, HttpException, HttpStatus, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { PermissionKey } from '../constants/permissions.constant';
import {
  AuthenticatedUser,
  CurrentUser,
  Public,
  RequirePermissions,
} from '../decorators/auth.decorators';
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
  UpdateOutletDto,
  UpdateStaffDto,
  VerifyOtpDto,
} from '../dto/auth.dto';
import { AuditLogService } from '../services/audit-log.service';
import { AuthService } from '../services/auth.service';
import { AccessGateway } from '../access.gateway';

@Controller('api/v1')
export class AuthController {
  private readonly pinIpHits = new Map<string, number[]>();

  constructor(
    private readonly authService: AuthService,
    private readonly auditLogService: AuditLogService,
    private readonly accessGateway: AccessGateway,
  ) {}

  @Public()
  @Post('auth/signup')
  signup(@Body() dto: SignupDto) {
    return this.authService.signup(dto);
  }

  @Public()
  @Post('auth/otp/request')
  requestOtp(@Body() dto: RequestOtpDto) {
    return this.authService.requestOtp(dto);
  }

  @Public()
  @Post('auth/otp/verify')
  verifyOtp(@Body() dto: VerifyOtpDto) {
    return this.authService.verifyOtp(dto);
  }

  @Public()
  @Post('auth/pin-login')
  pinLogin(@Body() dto: PinLoginDto, @Req() req?: { ip?: string }) {
    this.checkPinRate(req);
    return this.authService.pinLogin(dto);
  }

  @Public()
  @Post('auth/phone-pin-login')
  phonePinLogin(@Body() dto: PhonePinLoginDto, @Req() req?: { ip?: string }) {
    this.checkPinRate(req);
    return this.authService.phonePinLogin(dto);
  }

  private checkPinRate(req?: { ip?: string }) {
    const ip = req?.ip || 'unknown';
    const now = Date.now();
    const recent = (this.pinIpHits.get(ip) || []).filter((ts) => now - ts < 60_000);
    if (recent.length >= 20) {
      throw new HttpException('Too many PIN login attempts from this IP', HttpStatus.TOO_MANY_REQUESTS);
    }
    recent.push(now);
    this.pinIpHits.set(ip, recent);
  }

  @Public()
  @Post('auth/refresh')
  refresh(@Body() dto: RefreshTokenDto, @Headers('idempotency-key') attempt?: string) {
    return this.authService.refreshTokens(dto, attempt);
  }

  @Post('auth/logout')
  logout(
    @CurrentUser() user: AuthenticatedUser,
    @Body('refreshToken') refreshToken?: string,
  ) {
    return this.authService.logout(user, refreshToken);
  }

  @Get('auth/me')
  me(@CurrentUser() user: AuthenticatedUser) {
    return { id: user.userId, tenantId: user.tenantId, outletId: user.outletId, name: (user as AuthenticatedUser & { name: string }).name, role: user.roleName, permissions: user.permissions };
  }

  @RequirePermissions(PermissionKey.MANAGE_OUTLETS)
  @Post('outlets')
  createOutlet(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateOutletDto,
  ) {
    return this.authService.createOutlet(user, dto);
  }

  @Get('outlets')
  listOutlets(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.listOutlets(user.tenantId);
  }

  @RequirePermissions(PermissionKey.MANAGE_OUTLETS)
  @Patch('outlets/:id')
  async updateOutlet(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: UpdateOutletDto) {
    const outlet = await this.authService.updateOutlet(user, id, dto);
    if (dto.outletType !== undefined) {
      this.accessGateway.notifyOutletType(user.tenantId, outlet.id, outlet.outletType);
    }
    return outlet;
  }

  @RequirePermissions(PermissionKey.MANAGE_OUTLETS)
  @Delete('outlets/:id')
  deactivateOutlet(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.authService.deactivateOutlet(user, id);
  }

  @RequirePermissions(PermissionKey.MANAGE_STAFF)
  @Post('staff')
  createStaff(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateStaffDto,
  ) {
    return this.authService.createStaff(user, dto);
  }

  @RequirePermissions(PermissionKey.MANAGE_STAFF)
  @Get('staff')
  listStaff(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.listStaff(user.tenantId);
  }

  @RequirePermissions(PermissionKey.MANAGE_STAFF)
  @Patch('staff/:id')
  async updateStaff(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: UpdateStaffDto) {
    const result = await this.authService.updateStaff(user, id, dto);
    this.accessGateway.notifyTenant(user.tenantId);
    return result;
  }

  @RequirePermissions(PermissionKey.MANAGE_STAFF)
  @Delete('staff/:id')
  async deactivateStaff(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    const result = await this.authService.deactivateStaff(user, id);
    this.accessGateway.notifyTenant(user.tenantId);
    return result;
  }

  @RequirePermissions(PermissionKey.MANAGE_DEVICES)
  @Post('devices/register')
  registerDevice(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RegisterDeviceDto,
  ) {
    return this.authService.registerDevice(user, dto);
  }

  @RequirePermissions(PermissionKey.MANAGE_STAFF)
  @Get('permissions/matrix')
  getPermissionMatrix(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.getPermissionMatrix(user.tenantId);
  }

  @RequirePermissions(PermissionKey.MANAGE_STAFF)
  @Patch('permissions/menus')
  async updateRoleMenu(@CurrentUser() user:AuthenticatedUser,@Body() dto:UpdateRoleMenuDto){
    const result=await this.authService.updateRoleMenu(user,dto);
    this.accessGateway.notifyTenant(user.tenantId);
    return result;
  }

  @RequirePermissions(PermissionKey.MANAGE_STAFF)
  @Patch('permissions/matrix')
  async updatePermission(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdatePermissionDto,
  ) {
    const result = await this.authService.updatePermission(user, dto);
    this.accessGateway.notifyTenant(user.tenantId);
    return result;
  }

  @RequirePermissions(PermissionKey.VIEW_AUDIT_LOGS)
  @Get('audit-logs')
  listAuditLogs(
    @CurrentUser() user: AuthenticatedUser,
    @Query('limit') limit?: string,
  ) {
    return this.auditLogService.listForTenant(
      user.tenantId,
      limit ? parseInt(limit, 10) : 50,
    );
  }
}
