import { MigrationInterface, QueryRunner } from 'typeorm';

export class OrderBookings1700000000020 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
      ALTER TABLE online_orders ADD COLUMN scheduled_at timestamptz,
        ADD COLUMN party_size int, ADD COLUMN deferred_bill jsonb;
      ALTER TABLE reservations ADD COLUMN online_order_id uuid UNIQUE REFERENCES online_orders(id);
      CREATE INDEX idx_online_order_bill ON online_orders(tenant_id,outlet_id,order_id);
      CREATE INDEX idx_kot_progress ON kots(order_id,tenant_id,outlet_id) WHERE NOT is_void_kot;
    `);
  }
  async down(q: QueryRunner) {
    await q.query(`
      DROP INDEX idx_kot_progress;
      DROP INDEX idx_online_order_bill;
      ALTER TABLE reservations DROP COLUMN online_order_id;
      ALTER TABLE online_orders DROP COLUMN scheduled_at, DROP COLUMN party_size, DROP COLUMN deferred_bill;
    `);
  }
}
