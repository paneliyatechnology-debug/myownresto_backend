import { Transform } from 'class-transformer';
import {menuKeys} from '../constants/feature-access';
import {
  IsBoolean, IsInt, IsEmail, MaxLength,
  IsEnum,
  IsIn,
  ValidateIf,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
} from 'class-validator';
import { PermissionKey, RoleName } from '../constants/permissions.constant';

const OUTLET_TYPES = ['dine_in', 'qsr', 'cafe', 'cloud_kitchen', 'food_truck', 'shop', 'bakery', 'other'];

export class SignupDto {
  @Transform(({ value }) => typeof value === 'string' ? value.trim().toLowerCase() || null : value)
  @IsOptional()
  @MaxLength(254)
  @IsEmail()
  email?: string | null;

  @Matches(/^[a-z][a-z0-9_-]{1,23}$/) planCode!:string;
  @IsIn(['monthly','yearly']) billingCycle!:string;
  @IsInt() expectedAmount!:number;
  @IsInt() trialDays!:number;

  @ValidateIf((_, value) => value !== undefined) @IsIn(OUTLET_TYPES) outletType?: string;

  @IsString()
  @IsNotEmpty()
  businessName!: string;

  @IsString()
  @IsNotEmpty()
  ownerName!: string;

  @IsString()
  @Matches(/^\+?[1-9]\d{7,14}$/, { message: 'ownerPhone must be a valid phone number' })
  ownerPhone!: string;

  @IsOptional()
  @IsString()
  @Length(15, 15)
  gstin?: string;

  @IsString()
  @IsNotEmpty()
  outletName!: string;

  @IsString()
  @IsNotEmpty()
  outletCode!: string;

  @IsOptional()
  @IsString()
  outletAddress?: string;

  @IsString()
  @Length(4, 6)
  @Matches(/^\d+$/, { message: 'ownerPin must be 4-6 digits' })
  ownerPin!: string;
}

export class RequestOtpDto {
  @IsString()
  @Matches(/^\+?[1-9]\d{7,14}$/)
  phone!: string;
}

export class VerifyOtpDto {
  @IsString()
  @Matches(/^\+?[1-9]\d{7,14}$/)
  phone!: string;

  @IsString()
  @Length(4, 6)
  code!: string;

  @IsOptional()
  @IsUUID()
  deviceId?: string;
}

export class PinLoginDto {
  @IsUUID()
  tenantId!: string;

  @IsUUID()
  outletId!: string;

  @IsUUID()
  userId!: string;

  @IsString()
  @Length(4, 6)
  @Matches(/^\d+$/)
  pin!: string;

  @IsOptional()
  @IsUUID()
  deviceId?: string;
}

export class PhonePinLoginDto {
  // Existing clients send either login identifier in this field.
  @IsString()
  @Length(1, 254)
  phone!: string;

  @IsString()
  @Length(4, 6)
  @Matches(/^\d+$/)
  pin!: string;
}

export class RefreshTokenDto {
  @IsString()
  @IsNotEmpty()
  refreshToken!: string;
}

export class CreateOutletDto {
  @IsOptional() @IsUUID() brandId?: string;
  @IsOptional() @IsString() @Length(0, 120) city?: string;
  @ValidateIf((_, value) => value !== undefined) @IsIn(OUTLET_TYPES) outletType?: string;

  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsString()
  @IsNotEmpty()
  code!: string;

  @IsOptional()
  @IsString()
  address?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  @Length(15, 15)
  gstin?: string;
}

export class UpdateOutletDto {
  @ValidateIf((_, value) => value !== undefined) @IsIn(OUTLET_TYPES) outletType?: string;
  @IsOptional() @IsString() @IsNotEmpty() name?: string;
  @IsOptional() @IsString() @IsNotEmpty() code?: string;
  @IsOptional() @IsString() address?: string;
  @IsOptional() @IsString() phone?: string;
  @IsOptional() @IsString() @Length(15, 15) gstin?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class CreateStaffDto {
  @Transform(({ value }) => typeof value === 'string' ? value.trim().toLowerCase() || null : value)
  @IsOptional()
  @MaxLength(254)
  @IsEmail()
  email?: string | null;

  @IsUUID()
  outletId!: string;

  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsOptional()
  @IsString()
  @Matches(/^\+?[1-9]\d{7,14}$/)
  phone?: string;

  @IsEnum(RoleName)
  role!: RoleName;

  @IsString()
  @Length(4, 6)
  @Matches(/^\d+$/)
  pin!: string;
}

export class UpdateStaffDto {
  @Transform(({ value }) => typeof value === 'string' ? value.trim().toLowerCase() || null : value)
  @IsOptional()
  @MaxLength(254)
  @IsEmail()
  email?: string | null;

  @IsOptional() @IsUUID() outletId?: string;
  @IsOptional() @IsString() @IsNotEmpty() name?: string;
  @IsOptional() @IsString() @Matches(/^\+?[1-9]\d{7,14}$/) phone?: string;
  @IsOptional() @IsEnum(RoleName) role?: RoleName;
  @IsOptional() @IsString() @Length(4, 6) @Matches(/^\d+$/) pin?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class RegisterDeviceDto {
  @IsUUID()
  outletId!: string;

  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsString()
  @IsNotEmpty()
  deviceFingerprint!: string;

  @IsOptional()
  @IsString()
  platform?: string;
}

export class UpdatePermissionDto {
  @IsEnum(RoleName)
  role!: RoleName;

  @IsEnum(PermissionKey)
  permission!: PermissionKey;

  @IsBoolean()
  allowed!: boolean;
}

export class UpdateRoleMenuDto {
  @IsEnum(RoleName) role!: RoleName;
  @IsIn(menuKeys) feature!: typeof menuKeys[number];
  @IsBoolean() allowed!: boolean;
}
