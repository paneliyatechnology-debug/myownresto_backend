import { MigrationInterface, QueryRunner } from 'typeorm';

export class ExpenseDetails1700000000019 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE expenses
      ADD COLUMN IF NOT EXISTS gst_paise integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS payment_method varchar(16) NOT NULL DEFAULT 'cash'`);
  }

  async down(): Promise<void> {
    // Preserve posted expense details on rollback.
  }
}
