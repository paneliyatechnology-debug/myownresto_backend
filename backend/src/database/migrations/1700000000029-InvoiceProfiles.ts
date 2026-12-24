import {MigrationInterface, QueryRunner} from 'typeorm';

export class InvoiceProfiles1700000000029 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE saas_invoice_profiles (
      revision serial PRIMARY KEY,
      profile jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`);
  }
  async down() { throw new Error('Keep invoice profiles for historical receipts'); }
}
