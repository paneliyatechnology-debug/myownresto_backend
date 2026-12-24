import { MigrationInterface, QueryRunner } from 'typeorm';

export class PaymentMode1700000000010 implements MigrationInterface {
  name = 'PaymentMode1700000000010';
  async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['online_orders', 'orders', 'payments', 'kots']) {
      await queryRunner.query(`ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS payment_mode varchar(4) NOT NULL DEFAULT 'live' CHECK (payment_mode IN ('test','live'))`);
    }
    // The attempt's persisted test key is authoritative; do not infer mode from
    // customer input or from an account that may have been rotated since payment.
    await queryRunner.query(`UPDATE online_orders o SET payment_mode = 'test'
      FROM razorpay_test_orders a WHERE a.online_order_id = o.id AND a.tenant_id = o.tenant_id AND a.key_id LIKE 'rzp\\_test\\_%' ESCAPE '\\'`);
    await queryRunner.query(`UPDATE orders p SET payment_mode = 'test' FROM online_orders o
      WHERE p.id = o.order_id AND p.tenant_id = o.tenant_id AND p.outlet_id = o.outlet_id AND o.payment_mode = 'test'`);
    await queryRunner.query(`UPDATE payments SET payment_mode = 'test' WHERE provider = 'razorpay_test'`);
    await queryRunner.query(`UPDATE kots k SET payment_mode = 'test' FROM online_orders o
      WHERE k.order_id = o.order_id AND k.tenant_id = o.tenant_id AND k.outlet_id = o.outlet_id AND o.payment_mode = 'test'`);
  }
  async down(): Promise<void> { throw new Error('Payment mode data requires a verified backup and manual rollback.'); }
}
