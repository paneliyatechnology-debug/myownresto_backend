import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('happy_hour_rules')
export class HappyHourRuleEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @Index()
  @Column({ name: 'outlet_id', type: 'uuid' })
  outletId!: string;

  @Index()
  @Column({ name: 'item_id', type: 'uuid' })
  itemId!: string;

  @Column({ type: 'varchar', length: 80 })
  label!: string;

  @Column({ name: 'promo_price_paise', type: 'int' })
  promoPricePaise!: number;

  /** 24h HH:MM format, e.g. "15:00" */
  @Column({ name: 'start_time', type: 'varchar', length: 5 })
  startTime!: string;

  /** 24h HH:MM format, e.g. "18:00" */
  @Column({ name: 'end_time', type: 'varchar', length: 5 })
  endTime!: string;

  /** Comma-separated ISO day numbers 1(Mon)-7(Sun), e.g. "1,2,3,4,5" */
  @Column({ name: 'days_of_week', type: 'varchar', length: 32, default: '1,2,3,4,5,6,7' })
  daysOfWeek!: string;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive!: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
