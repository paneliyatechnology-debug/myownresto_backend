import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { GstMode, GstRate } from '../../../common/money.util';

export type DietaryType = 'veg' | 'non_veg' | 'egg';

@Entity('items')
@Index(['tenantId', 'updatedAt'])
export class MenuItemEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @Index()
  @Column({ name: 'outlet_id', type: 'uuid' })
  outletId!: string;

  @Index()
  @Column({ name: 'category_id', type: 'uuid' })
  categoryId!: string;

  @Column({ type: 'varchar', length: 160 })
  name!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ name: 'dietary_type', type: 'varchar', length: 16, default: 'veg' })
  dietaryType!: DietaryType;

  @Column({ name: 'base_price_paise', type: 'int' })
  basePricePaise!: number;

  @Column({ name: 'gst_rate', type: 'int', default: 5 })
  gstRate!: GstRate;

  @Column({ name: 'gst_mode', type: 'varchar', length: 16, default: 'exclusive' })
  gstMode!: GstMode;

  @Column({ name: 'hsn_code', type: 'varchar', length: 16, nullable: true })
  hsnCode!: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  barcode!: string | null;

  @Column({ name: 'image_url', type: 'text', nullable: true })
  imageUrl!: string | null;

  @Column({ name: 'kitchen_station', type: 'varchar', length: 48, default: 'main' })
  kitchenStation!: string;

  @Column({ name: 'is_available', type: 'boolean', default: true })
  isAvailable!: boolean;

  @Column({ type: 'varchar', length: 120, nullable: true })
  subcategory!: string | null;

  @Column({ name: 'discounted_price_paise', type: 'int', nullable: true })
  discountedPricePaise!: number | null;

  @Column({ name: 'prep_time_mins', type: 'int', default: 15 })
  prepTimeMins!: number;

  @Column({ name: 'is_recommended', type: 'boolean', default: false })
  isRecommended!: boolean;

  @Column({ name: 'dine_in_available', type: 'boolean', default: true })
  dineInAvailable!: boolean;

  @Column({ name: 'takeaway_available', type: 'boolean', default: true })
  takeawayAvailable!: boolean;

  @Column({ name: 'online_available', type: 'boolean', default: true })
  onlineAvailable!: boolean;

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder!: number;

  @Column({ type: 'jsonb', default: {} })
  translations!: Record<string, { name: string; description?: string }>;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @DeleteDateColumn({ name: 'deleted_at', type: 'timestamptz', nullable: true })
  deletedAt!: Date | null;
}
