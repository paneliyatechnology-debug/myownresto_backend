import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type TableStatus = 'free' | 'running' | 'billed';

@Entity('tables')
@Index(['tenantId', 'outletId', 'code'], { unique: true })
export class TableEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @Index()
  @Column({ name: 'outlet_id', type: 'uuid' })
  outletId!: string;

  @Column({ name: 'area_id', type: 'uuid' })
  areaId!: string;

  @Column({ type: 'varchar', length: 32 })
  code!: string;

  @Column({ type: 'varchar', length: 64 })
  name!: string;

  @Column({ type: 'int', default: 4 })
  capacity!: number;

  @Column({ type: 'varchar', length: 16, default: 'free' })
  status!: TableStatus;

  @Column({ name: 'active_order_id', type: 'uuid', nullable: true })
  activeOrderId!: string | null;

  @Column({ name: 'merged_into_table_id', type: 'uuid', nullable: true })
  mergedIntoTableId!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
