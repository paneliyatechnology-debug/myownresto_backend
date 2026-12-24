import { MigrationInterface, QueryRunner } from 'typeorm';

export class RazorpayAccounts1700000000007 implements MigrationInterface {
  name = 'RazorpayAccounts1700000000007';
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE IF NOT EXISTS razorpay_accounts (
      tenant_id uuid PRIMARY KEY REFERENCES tenants(id),
      key_id varchar(120) NOT NULL,
      encrypted_key_secret text NOT NULL,
      encrypted_webhook_secret text NOT NULL,
      enabled boolean NOT NULL DEFAULT false,
      last_verified_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
  }
  async down(): Promise<void> {
    throw new Error('Manual rollback requires a verified backup of payment credentials.');
  }
}
