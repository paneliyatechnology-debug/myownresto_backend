import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type DeviceLicenseState = 'active' | 'trial' | 'grace' | 'suspended';

@Entity('devices')
@Index(['tenantId', 'deviceFingerprint'], { unique: true })
export class DeviceEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @Index()
  @Column({ name: 'outlet_id', type: 'uuid' })
  outletId!: string;

  @Column({ type: 'varchar', length: 120 })
  name!: string;

  @Column({ name: 'device_fingerprint', type: 'varchar', length: 128 })
  deviceFingerprint!: string;

  @Column({ type: 'varchar', length: 32, default: 'pos' })
  platform!: string;

  @Column({ name: 'license_state', type: 'varchar', length: 24, default: 'trial' })
  licenseState!: DeviceLicenseState;

  @Column({ name: 'last_seen_at', type: 'timestamptz', nullable: true })
  lastSeenAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
