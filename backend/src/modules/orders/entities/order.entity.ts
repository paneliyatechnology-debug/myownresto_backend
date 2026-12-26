import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type OrderType = 'dine_in' | 'takeout' | 'delivery';
export type OrderStatus = 'open' | 'kot_sent' | 'billed' | 'settled' | 'void';
export type DiscountType = 'none' | 'percent' | 'flat' | 'coupon';

@Entity('orders')
@Index(['tenantId', 'outletId', 'clientOrderId'], { unique: true })
export class OrderEntity {
  @Column({ name: 'customer_name', type: 'varchar', length: 100, nullable: true, select: false })
  customerName?: string | null;

  @Column({ name: 'customer_phone', type: 'varchar', length: 13, nullable: true, select: false })
  customerPhone?: string | null;

  @Column({ name: 'payment_mode', type: 'varchar', length: 4, default: 'live' })
  paymentMode!: 'test' | 'live';
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @Index()
  @Column({ name: 'outlet_id', type: 'uuid' })
  outletId!: string;

  /** Offline device-generated idempotency UUID */
  @Column({ name: 'client_order_id', type: 'varchar', length: 80 })
  clientOrderId!: string;

  @Column({ name: 'order_number', type: 'varchar', length: 32 })
  orderNumber!: string;

  @Column({ name: 'order_type', type: 'varchar', length: 16 })
  orderType!: OrderType;

  @Column({ name: 'table_id', type: 'uuid', nullable: true })
  tableId!: string | null;

  @Column({ type: 'varchar', length: 16, default: 'open' })
  status!: OrderStatus;

  @Column({ name: 'is_held', type: 'boolean', default: false })
  isHeld!: boolean;

  @Column({ name: 'staff_user_id', type: 'uuid', nullable: true })
  staffUserId!: string | null;

  @Column({ name: 'device_id', type: 'uuid', nullable: true })
  deviceId!: string | null;

  @Column({ name: 'discount_type', type: 'varchar', length: 16, default: 'none' })
  discountType!: DiscountType;

  @Column({ name: 'discount_value', type: 'int', default: 0 })
  discountValue!: number;

  @Column({ name: 'coupon_code', type: 'varchar', length: 40, nullable: true })
  couponCode!: string | null;

  @Column({ name: 'service_charge_rate', type: 'int', default: 0 })
  serviceChargeRate!: number;

  @Column({ name: 'subtotal_paise', type: 'int', default: 0 })
  subtotalPaise!: number;

  @Column({ name: 'discount_paise', type: 'int', default: 0 })
  discountPaise!: number;

  @Column({ name: 'delivery_charge_paise', type: 'int', default: 0 })
  deliveryChargePaise!: number;

  @Column({ name: 'service_charge_paise', type: 'int', default: 0 })
  serviceChargePaise!: number;

  @Column({ name: 'gst_paise', type: 'int', default: 0 })
  gstPaise!: number;

  @Column({ name: 'cgst_paise', type: 'int', default: 0 })
  cgstPaise!: number;

  @Column({ name: 'sgst_paise', type: 'int', default: 0 })
  sgstPaise!: number;

  @Column({ name: 'round_off_paise', type: 'int', default: 0 })
  roundOffPaise!: number;

  @Column({ name: 'total_paise', type: 'int', default: 0 })
  totalPaise!: number;

  @Column({ name: 'paid_paise', type: 'int', default: 0 })
  paidPaise!: number;

  @Column({ name: 'void_reason', type: 'varchar', length: 200, nullable: true })
  voidReason!: string | null;

  @Column({ name: 'reprint_count', type: 'int', default: 0 })
  reprintCount!: number;

  @Column({ type: 'varchar', length: 24, default: 'pos' })
  source!: string;

  @Column({ type: 'int', default: 1 })
  version!: number;

  @Column({ name: 'guest_count', type: 'int', default: 2 })
  guestCount!: number;

  @Column({ name: 'last_edited_by_user_id', type: 'uuid', nullable: true })
  lastEditedByUserId!: string | null;

  @Column({ name: 'last_edited_by_name', type: 'varchar', length: 120, nullable: true })
  lastEditedByName!: string | null;

  @Column({ name: 'last_edited_at', type: 'timestamptz', nullable: true })
  lastEditedAt!: Date | null;

  @Column({ name: 'cancellation_status', type: 'varchar', length: 24, default: 'none' })
  cancellationStatus!: 'none' | 'pending_approval' | 'approved' | 'rejected';

  @Column({ name: 'cancellation_reason', type: 'varchar', length: 240, nullable: true })
  cancellationReason!: string | null;

  @Column({ name: 'cancellation_requested_by_user_id', type: 'uuid', nullable: true })
  cancellationRequestedByUserId!: string | null;

  @Column({ name: 'cancellation_requested_by_name', type: 'varchar', length: 120, nullable: true })
  cancellationRequestedByName!: string | null;

  @Column({ name: 'approved_by_user_id', type: 'uuid', nullable: true })
  approvedByUserId!: string | null;

  @Column({ name: 'approved_by_name', type: 'varchar', length: 120, nullable: true })
  approvedByName!: string | null;

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
