import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type PaymentMethod = 'cash' | 'upi' | 'card' | 'wallet' | 'online_gateway';
export type PaymentStatus = 'pending' | 'captured' | 'failed' | 'refunded';

@Entity('payments')
@Index(['tenantId', 'idempotencyKey'], { unique: true })
export class PaymentEntity {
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

  @Column({ type: 'varchar', length: 16 })
  method!: PaymentMethod;

  @Column({ type: 'varchar', length: 32, default: 'manual' })
  provider!: string;

  @Column({ name: 'amount_paise', type: 'int' })
  amountPaise!: number;

  @Column({ name: 'tendered_paise', type: 'int', nullable: true })
  tenderedPaise!: number | null;

  @Column({ name: 'change_paise', type: 'int', default: 0 })
  changePaise!: number;

  @Column({ name: 'refunded_paise', type: 'int', default: 0 })
  refundedPaise!: number;

  @Column({ type: 'varchar', length: 16, default: 'captured' })
  status!: PaymentStatus;

  @Column({ name: 'provider_ref', type: 'varchar', length: 128, nullable: true })
  providerRef!: string | null;

  @Column({ name: 'upi_qr_payload', type: 'text', nullable: true })
  upiQrPayload!: string | null;

  @Column({ name: 'idempotency_key', type: 'varchar', length: 128 })
  idempotencyKey!: string;

  @Column({ type: 'jsonb', nullable: true })
  metadata!: Record<string, unknown> | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
