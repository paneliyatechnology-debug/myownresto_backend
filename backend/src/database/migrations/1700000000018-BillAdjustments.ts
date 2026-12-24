import { MigrationInterface, QueryRunner } from 'typeorm';

export class BillAdjustments1700000000018 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_charge_paise integer NOT NULL DEFAULT 0');
    await runner.query('ALTER TABLE order_items ADD COLUMN IF NOT EXISTS item_discount_paise integer NOT NULL DEFAULT 0');
  }
  async down(): Promise<void> {
    // Retain amounts for previously issued bills.
  }
}
