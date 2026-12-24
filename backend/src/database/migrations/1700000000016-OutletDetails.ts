import { MigrationInterface, QueryRunner } from 'typeorm';

export class OutletDetails1700000000016 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE outlets
        ADD COLUMN IF NOT EXISTS city varchar(120),
        ADD COLUMN IF NOT EXISTS brand_id uuid REFERENCES mo_brands(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS outlet_type varchar(24) NOT NULL DEFAULT 'dine_in'
    `);
  }

  async down(): Promise<void> {
    // Existing installations may have had these columns before this migration.
  }
}
