import { MigrationInterface, QueryRunner } from 'typeorm';
export class OnlinePaymentConfirmation1700000000011 implements MigrationInterface {
  name = 'OnlinePaymentConfirmation1700000000011';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE IF NOT EXISTS online_payment_confirmations (
      online_order_id uuid PRIMARY KEY REFERENCES online_orders(id), tenant_id uuid NOT NULL REFERENCES tenants(id),
      payment_id uuid NOT NULL UNIQUE REFERENCES payments(id), gateway_payment_id varchar(80) NOT NULL UNIQUE,
      created_at timestamptz NOT NULL DEFAULT now())`);
    await q.query(`CREATE TABLE IF NOT EXISTS kitchen_notification_outbox (
      kot_id uuid PRIMARY KEY REFERENCES kots(id), tenant_id uuid NOT NULL REFERENCES tenants(id),
      delivered_at timestamptz, created_at timestamptz NOT NULL DEFAULT now())`);
  }
  async down(): Promise<void> { throw new Error('Payment confirmation records require a verified backup and manual rollback.'); }
}
