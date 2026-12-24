import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity('razorpay_accounts')
export class RazorpayAccountEntity {
  @PrimaryColumn({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @PrimaryColumn({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ name: 'key_id', type: 'varchar', length: 120 }) keyId!: string;
  @Column({ name: 'encrypted_key_secret', type: 'text', select: false }) encryptedKeySecret!: string;
  @Column({ name: 'encrypted_webhook_secret', type: 'text', select: false }) encryptedWebhookSecret!: string;
  @Column({ type: 'boolean', default: false }) enabled!: boolean;
  @Column({ name: 'last_verified_at', type: 'timestamptz', nullable: true }) lastVerifiedAt!: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}
