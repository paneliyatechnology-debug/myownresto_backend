import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type KotStatus = 'new' | 'preparing' | 'ready' | 'served';

export interface KotLineItem {
  orderItemId: string;
  itemName: string;
  variantName?: string | null;
  quantity: number;
  notes?: string | null;
  isVoid: boolean;
  struckOff?: boolean;
}

@Entity('kots')
export class KotEntity {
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

  @Index()
  @Column({ name: 'order_id', type: 'uuid' })
  orderId!: string;

  @Column({ name: 'kot_number', type: 'varchar', length: 32 })
  kotNumber!: string;

  @Column({ name: 'kitchen_station', type: 'varchar', length: 48 })
  kitchenStation!: string;

  @Column({ type: 'varchar', length: 16, default: 'preparing' })
  status!: KotStatus;

  @Column({ name: 'is_void_kot', type: 'boolean', default: false })
  isVoidKot!: boolean;

  @Column({ type: 'jsonb', default: [] })
  items!: KotLineItem[];

  @Column({ name: 'reprint_count', type: 'int', default: 0 })
  reprintCount!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
