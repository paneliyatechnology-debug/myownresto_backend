import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Min,
  Max,
  Length, Matches,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { DiscountType, OrderType } from '../entities/order.entity';

export class OrderItemInputDto {
  @IsOptional() @IsInt() @Min(0) itemDiscountPaise?: number;
  @IsOptional() @IsString() @Length(1, 160) customName?: string;
  @IsOptional() @IsIn([0, 5, 12, 18, 28]) customGstRate?: 0 | 5 | 12 | 18 | 28;

  @IsUUID()
  itemId!: string;

  @IsOptional()
  @IsString()
  variantName?: string;

  @IsInt()
  @Min(1)
  quantity!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  unitPricePaise?: number;

  @IsOptional()
  @IsString()
  notes?: string;
}

class BillChargesDto {
  @IsOptional() @IsString() @Length(0, 100) customerName?: string;
  @IsOptional() @Matches(/^(?:\+91)?\d{10}$/) customerPhone?: string;
  @IsOptional() @IsIn(['none', 'percent', 'flat']) discountType?: DiscountType;
  @IsOptional() @IsInt() @Min(0) discountValue?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100) serviceChargeRate?: number;
  @IsOptional() @IsInt() @Min(0) deliveryChargePaise?: number;
}

export class CreateOrderDto extends BillChargesDto {
  @IsOptional()
  @IsString()
  clientOrderId?: string;

  @IsIn(['dine_in', 'takeout', 'delivery'])
  orderType!: OrderType;

  @IsOptional()
  @IsUUID()
  tableId?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OrderItemInputDto)
  items!: OrderItemInputDto[];
}

export class UpdateOrderItemsDto extends BillChargesDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => OrderItemInputDto)
  items!: OrderItemInputDto[];
}

export class OpenTableOrderDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  guestCount?: number;

  @IsOptional()
  @IsUUID()
  outletId?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OrderItemInputDto)
  items?: OrderItemInputDto[];
}

export class AddOrderItemsDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  guestCount?: number;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => OrderItemInputDto)
  items!: OrderItemInputDto[];
}

export class EditOrderItemDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  quantity?: number;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class VoidRequestDto {
  @IsString()
  @IsNotEmpty()
  reason!: string;
}

export class VoidRejectDto {
  @IsOptional()
  @IsString()
  reason?: string;
}

export class ApplyDiscountDto {
  @IsIn(['none', 'percent', 'flat', 'coupon'])
  discountType!: DiscountType;

  @IsInt()
  @Min(0)
  discountValue!: number;

  @IsOptional()
  @IsString()
  couponCode?: string;
}

export class MergeTablesDto {
  @IsUUID()
  sourceTableId!: string;

  @IsUUID()
  targetTableId!: string;
}

export class TransferItemsDto {
  @IsUUID()
  targetTableId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('4', { each: true })
  orderItemIds!: string[];
}

export class HoldOrderDto {
  @IsBoolean()
  isHeld!: boolean;
}

export class VoidOrderDto {
  @IsString()
  @IsNotEmpty()
  reason!: string;
}

export class SplitBillDto {
  @IsIn(['by_person', 'by_item'])
  mode!: 'by_person' | 'by_item';

  @IsOptional()
  @IsInt()
  @Min(2)
  peopleCount?: number;

  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  orderItemIds?: string[];
}
