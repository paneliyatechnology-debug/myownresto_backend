import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { GstMode, GstRate } from '../../../common/money.util';

@Entity('order_items')
export class OrderItemEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @Index()
  @Column({ name: 'outlet_id', type: 'uuid' })
  outletId!: string;

  @Index()
  @Column({ name: 'order_id', type: 'uuid' })
  orderId!: string;

  @Column({ name: 'item_id', type: 'uuid' })
  itemId!: string;

  @Column({ name: 'item_name', type: 'varchar', length: 160 })
  itemName!: string;

  @Column({ name: 'variant_name', type: 'varchar', length: 64, nullable: true })
  variantName!: string | null;

  @Column({ name: 'kitchen_station', type: 'varchar', length: 48, default: 'main' })
  kitchenStation!: string;

  @Column({ name: 'item_discount_paise', type: 'int', default: 0 })
  itemDiscountPaise!: number;

  @Column({ name: 'unit_price_paise', type: 'int' })
  unitPricePaise!: number;

  @Column({ type: 'int' })
  quantity!: number;

  @Column({ name: 'gst_rate', type: 'int', default: 5 })
  gstRate!: GstRate;

  @Column({ name: 'gst_mode', type: 'varchar', length: 16, default: 'exclusive' })
  gstMode!: GstMode;

  @Column({ name: 'gst_paise', type: 'int', default: 0 })
  gstPaise!: number;

  @Column({ name: 'total_paise', type: 'int', default: 0 })
  totalPaise!: number;

  @Column({ type: 'varchar', length: 240, nullable: true })
  notes!: string | null;

  @Column({ name: 'kot_sent_qty', type: 'int', default: 0 })
  kotSentQty!: number;

  @Column({ name: 'is_voided', type: 'boolean', default: false })
  isVoided!: boolean;

  @Column({ name: 'added_by_user_id', type: 'uuid', nullable: true })
  addedByUserId!: string | null;

  @Column({ name: 'added_by_name', type: 'varchar', length: 120, nullable: true })
  addedByName!: string | null;

  @Column({ name: 'updated_by_user_id', type: 'uuid', nullable: true })
  updatedByUserId!: string | null;

  @Column({ name: 'updated_by_name', type: 'varchar', length: 120, nullable: true })
  updatedByName!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
