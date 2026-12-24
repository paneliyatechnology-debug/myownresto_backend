import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { GstMode, GstRate, VALID_GST_RATES } from '../../../common/money.util';
import { DietaryType } from '../entities/menu-item.entity';

export class CreateCategoryDto {
  @IsOptional()
  @IsUUID()
  outletId?: string;

  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

export class UpdateCategoryDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class VariantInputDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsInt()
  @Min(0)
  pricePaise!: number;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class AddonInputDto {
  @IsString()
  @IsNotEmpty()
  groupName!: string;

  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsInt()
  @Min(0)
  pricePaise!: number;

  @IsOptional()
  @IsBoolean()
  isRequired?: boolean;
}

export class CreateMenuItemDto {
  @IsOptional()
  @IsUUID()
  outletId?: string;

  @IsUUID()
  categoryId!: string;

  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsIn(['veg', 'non_veg', 'egg'])
  dietaryType?: DietaryType;

  @IsInt()
  @Min(0)
  basePricePaise!: number;

  @IsOptional()
  @IsIn(VALID_GST_RATES as unknown as number[])
  gstRate?: GstRate;

  @IsOptional()
  @IsIn(['inclusive', 'exclusive'])
  gstMode?: GstMode;

  @IsOptional()
  @IsString()
  hsnCode?: string;

  @IsOptional()
  @IsString()
  barcode?: string;

  @IsOptional()
  @IsString()
  imageUrl?: string;

  @IsOptional()
  @IsString()
  kitchenStation?: string;

  @IsOptional()
  @IsBoolean()
  isAvailable?: boolean;

  @IsOptional()
  @IsString()
  subcategory?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  discountedPricePaise?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  prepTimeMins?: number;

  @IsOptional()
  @IsBoolean()
  isRecommended?: boolean;

  @IsOptional()
  @IsBoolean()
  dineInAvailable?: boolean;

  @IsOptional()
  @IsBoolean()
  takeawayAvailable?: boolean;

  @IsOptional()
  @IsBoolean()
  onlineAvailable?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => VariantInputDto)
  variants?: VariantInputDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AddonInputDto)
  addons?: AddonInputDto[];
}

export class UpdateMenuItemDto {
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => VariantInputDto)
  variants?: VariantInputDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AddonInputDto)
  addons?: AddonInputDto[];


  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsIn(['veg', 'non_veg', 'egg'])
  dietaryType?: DietaryType;

  @IsOptional()
  @IsInt()
  @Min(0)
  basePricePaise?: number;

  @IsOptional()
  @IsIn(VALID_GST_RATES as unknown as number[])
  gstRate?: GstRate;

  @IsOptional()
  @IsIn(['inclusive', 'exclusive'])
  gstMode?: GstMode;

  @IsOptional()
  @IsString()
  hsnCode?: string;

  @IsOptional()
  @IsString()
  barcode?: string;

  @IsOptional()
  @IsString()
  imageUrl?: string;

  @IsOptional()
  @IsString()
  kitchenStation?: string;

  @IsOptional()
  @IsBoolean()
  isAvailable?: boolean;

  @IsOptional()
  @IsString()
  subcategory?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  discountedPricePaise?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  prepTimeMins?: number;

  @IsOptional()
  @IsBoolean()
  isRecommended?: boolean;

  @IsOptional()
  @IsBoolean()
  dineInAvailable?: boolean;

  @IsOptional()
  @IsBoolean()
  takeawayAvailable?: boolean;

  @IsOptional()
  @IsBoolean()
  onlineAvailable?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

export class ToggleAvailabilityDto {
  @IsBoolean()
  isAvailable!: boolean;
}

export class UpsertOutletOverrideDto {
  @IsUUID()
  outletId!: string;

  @IsInt()
  @Min(0)
  pricePaise!: number;

  @IsOptional()
  @IsBoolean()
  isAvailable?: boolean;

  @IsOptional()
  @IsString()
  subcategory?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  discountedPricePaise?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  prepTimeMins?: number;

  @IsOptional()
  @IsBoolean()
  isRecommended?: boolean;

  @IsOptional()
  @IsBoolean()
  dineInAvailable?: boolean;

  @IsOptional()
  @IsBoolean()
  takeawayAvailable?: boolean;

  @IsOptional()
  @IsBoolean()
  onlineAvailable?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

export class ReorderIdsDto {
  @IsArray()
  @IsUUID('4', { each: true })
  ids!: string[];
}

export class BulkItemActionDto {
  @IsArray()
  @IsUUID('4', { each: true })
  itemIds!: string[];

  @IsIn(['enable', 'disable', 'delete', 'change_category'])
  action!: 'enable' | 'disable' | 'delete' | 'change_category';

  @IsOptional()
  @IsUUID()
  categoryId?: string;
}

export class CreateHappyHourDto {
  @IsOptional()
  @IsUUID()
  outletId?: string;

  @IsString()
  @IsNotEmpty()
  label!: string;

  @IsInt()
  @Min(0)
  promoPricePaise!: number;

  @IsString()
  @Matches(/^\d{2}:\d{2}$/, { message: 'startTime must be HH:MM' })
  startTime!: string;

  @IsString()
  @Matches(/^\d{2}:\d{2}$/, { message: 'endTime must be HH:MM' })
  endTime!: string;

  @IsOptional()
  @IsString()
  daysOfWeek?: string;
}

export class TranslateMenuDto {
  @IsString()
  @IsNotEmpty()
  targetLanguage!: string;

  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  itemIds?: string[];
}

export class GenerateDishImageDto {
  @IsString()
  @IsNotEmpty()
  itemName!: string;

  @IsOptional()
  @IsInt()
  regenerateSeed?: number;
}

export class BulkMenuItemDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsString()
  @IsNotEmpty()
  categoryName!: string;

  @IsNumber()
  @Min(0)
  priceRupees!: number;

  @IsOptional()
  @IsIn(['veg', 'non_veg', 'egg'])
  dietaryType?: DietaryType;

  @IsOptional()
  @IsInt()
  gstRate?: number;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  imageUrl?: string | null;

  @IsOptional()
  @IsString()
  kitchenStation?: string;

  @IsOptional()
  @IsArray()
  variants?: Array<{ name: string; priceRupees: number }>;

  @IsOptional()
  @IsArray()
  addons?: Array<{ groupName: string; name: string; priceRupees: number }>;
}

export class BulkSaveMenuDto {
  @IsOptional()
  @IsUUID()
  outletId?: string;

  @IsOptional()
  @IsUUID()
  jobId?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BulkMenuItemDto)
  items!: BulkMenuItemDto[];
}
