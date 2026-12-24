import { MigrationInterface, QueryRunner } from 'typeorm';

export class RazorpayTestOrders1700000000008 implements MigrationInterface {
  name = 'RazorpayTestOrders1700000000008';
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE IF NOT EXISTS razorpay_test_orders (
      online_order_id uuid PRIMARY KEY REFERENCES online_orders(id),
      tenant_id uuid NOT NULL REFERENCES tenants(id),
      key_id varchar(120) NOT NULL,
      amount_paise integer NOT NULL CHECK (amount_paise > 0),
      razorpay_order_id varchar(80) UNIQUE,
      state varchar(16) NOT NULL CHECK (state IN ('creating', 'created')),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
  }
  async down(): Promise<void> {
    throw new Error('Payment records require a verified backup and manual rollback.');
  }
}
