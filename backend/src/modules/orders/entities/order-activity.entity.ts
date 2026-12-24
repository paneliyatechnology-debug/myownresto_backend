import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export type OrderActivityAction =
  | 'order_opened'
  | 'item_added'
  | 'qty_updated'
  | 'note_updated'
  | 'item_removed'
  | 'kot_sent'
  | 'discount_applied'
  | 'order_billed'
  | 'cancel_requested'
  | 'cancel_approved'
  | 'cancel_rejected'
  | 'order_voided'
  | 'payment_captured'
  | 'order_settled';

@Entity('order_activities')
@Index(['tenantId', 'outletId', 'orderId', 'createdAt'])
export class OrderActivityEntity {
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

  @Column({ name: 'table_id', type: 'uuid', nullable: true })
  tableId!: string | null;

  @Column({ name: 'actor_user_id', type: 'uuid', nullable: true })
  actorUserId!: string | null;

  @Column({ name: 'actor_name', type: 'varchar', length: 120 })
  actorName!: string;

  @Column({ name: 'actor_role', type: 'varchar', length: 32 })
  actorRole!: string;

  @Column({ type: 'varchar', length: 48 })
  action!: OrderActivityAction;

  @Column({ name: 'item_id', type: 'uuid', nullable: true })
  itemId!: string | null;

  @Column({ name: 'item_name', type: 'varchar', length: 160, nullable: true })
  itemName!: string | null;

  @Column({ name: 'previous_value', type: 'jsonb', nullable: true })
  previousValue!: Record<string, unknown> | null;

  @Column({ name: 'new_value', type: 'jsonb', nullable: true })
  newValue!: Record<string, unknown> | null;

  @Column({ type: 'varchar', length: 280 })
  summary!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
