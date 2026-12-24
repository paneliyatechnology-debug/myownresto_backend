import { StaffAlerts, StaffPushController } from './staff-alerts';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthController } from './controllers/auth.controller';
import { AuditLogEntity } from './entities/audit-log.entity';
import { DeviceEntity } from './entities/device.entity';
import { OtpCodeEntity } from './entities/otp-code.entity';
import { OutletEntity } from './entities/outlet.entity';
import { PermissionEntity } from './entities/permission.entity';
import { RefreshTokenEntity } from './entities/refresh-token.entity';
import { RoleEntity } from './entities/role.entity';
import { TenantEntity } from './entities/tenant.entity';
import { UserEntity } from './entities/user.entity';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { PermissionsGuard } from './guards/permissions.guard';
import { AuditLogService } from './services/audit-log.service';
import { AuthService } from './services/auth.service';
import { AccessGateway } from './access.gateway';

@Module({
  imports: [
    JwtModule.register({}),
    TypeOrmModule.forFeature([
      TenantEntity,
      OutletEntity,
      RoleEntity,
      PermissionEntity,
      UserEntity,
      DeviceEntity,
      RefreshTokenEntity,
      OtpCodeEntity,
      AuditLogEntity,
    ]),
  ],
  controllers: [AuthController, StaffPushController],
  providers: [
    AuthService,
    AuditLogService,
    AccessGateway, StaffAlerts,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
  exports: [StaffAlerts, AuthService, AuditLogService, JwtModule],
})
export class AuthModule {}
