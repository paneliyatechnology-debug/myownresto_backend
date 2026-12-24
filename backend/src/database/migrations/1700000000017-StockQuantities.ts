import { MigrationInterface, QueryRunner } from 'typeorm';

export class StockQuantities1700000000017 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE ingredients ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true');
    await runner.query('ALTER TABLE stock_movements ALTER COLUMN delta_qty TYPE numeric(20,6) USING delta_qty::numeric');
  }

  async down(): Promise<void> {
    // Preserve fractional movements and archive flags on rollback.
  }
}
