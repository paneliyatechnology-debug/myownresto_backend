import { MigrationInterface, QueryRunner } from 'typeorm';

export class RazorpayTestPaymentEvidence1700000000009 implements MigrationInterface {
  name = 'RazorpayTestPaymentEvidence1700000000009';
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE IF NOT EXISTS razorpay_test_payment_evidence (
      online_order_id uuid PRIMARY KEY REFERENCES online_orders(id),
      tenant_id uuid NOT NULL REFERENCES tenants(id),
      razorpay_order_id varchar(80) NOT NULL UNIQUE,
      razorpay_payment_id varchar(80) NOT NULL UNIQUE,
      amount_paise integer NOT NULL CHECK (amount_paise > 0),
      currency varchar(3) NOT NULL CHECK (currency = 'INR'),
      verified_at timestamptz NOT NULL DEFAULT now()
    )`);
  }
  async down(): Promise<void> { throw new Error('Payment evidence requires a verified backup and manual rollback.'); }
}
