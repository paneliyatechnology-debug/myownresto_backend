import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type MenuImportJobStatus =
  | 'scanning'
  | 'review'
  | 'importing'
  | 'completed'
  | 'failed'
  | 'dismissed';

@Entity('menu_import_jobs')
@Index(['tenantId', 'outletId'])
export class MenuImportJobEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId!: string;

  @Column({ name: 'outlet_id', type: 'uuid' })
  outletId!: string;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  @Column({ name: 'file_name', type: 'varchar', length: 255 })
  fileName!: string;

  @Column({ name: 'mime_type', type: 'varchar', length: 80 })
  mimeType!: string;

  @Column({ type: 'varchar', length: 24, default: 'review' })
  status!: MenuImportJobStatus;

  @Column({ name: 'items_json', type: 'jsonb', default: [] })
  itemsJson!: any[];

  @Column({ name: 'imported_count', type: 'int', default: 0 })
  importedCount!: number;

  @Column({ name: 'error_message', type: 'text', nullable: true })
  errorMessage!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
