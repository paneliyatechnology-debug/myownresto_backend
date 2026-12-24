import { MigrationInterface, QueryRunner } from 'typeorm';

export class MenuCatalogFields1700000000015 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    // Some outlets already have these fields from earlier manual upgrades.
    await queryRunner.query(`
      ALTER TABLE items
        ADD COLUMN IF NOT EXISTS subcategory varchar(120),
        ADD COLUMN IF NOT EXISTS discounted_price_paise integer,
        ADD COLUMN IF NOT EXISTS prep_time_mins integer NOT NULL DEFAULT 15,
        ADD COLUMN IF NOT EXISTS is_recommended boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS dine_in_available boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS takeaway_available boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS online_available boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 0
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS menu_import_jobs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id),
        outlet_id uuid NOT NULL REFERENCES outlets(id),
        user_id uuid REFERENCES users(id) ON DELETE SET NULL,
        file_name varchar(255) NOT NULL,
        mime_type varchar(80) NOT NULL,
        status varchar(24) NOT NULL DEFAULT 'review',
        items_json jsonb NOT NULL DEFAULT '[]'::jsonb,
        imported_count integer NOT NULL DEFAULT 0,
        error_message text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_menu_jobs_outlet
        ON menu_import_jobs (tenant_id, outlet_id, updated_at DESC)
    `);
  }

  public async down(): Promise<void> {
    // Old application versions ignore the additive fields. A rollback must
    // retain imported menus and fields that may predate this migration.
  }
}
