import {MigrationInterface, QueryRunner} from 'typeorm';

export class BookingPolicy1700000000022 implements MigrationInterface {
  async up(q:QueryRunner) {
    await q.query(`
      ALTER TABLE online_menu_settings ADD COLUMN booking_policy jsonb;
      ALTER TABLE online_orders ADD COLUMN slot_minutes integer NOT NULL DEFAULT 90,
        ADD COLUMN payment_deadline timestamptz;
      CREATE INDEX idx_advance_expiry ON online_orders(payment_deadline)
        WHERE online_status='awaiting_payment' AND payment_deadline IS NOT NULL;
      CREATE TABLE booking_payments(
        online_id uuid PRIMARY KEY REFERENCES online_orders(id),
        key_id text NOT NULL, provider_order text UNIQUE NOT NULL,
        provider_payment text UNIQUE, amount integer NOT NULL CHECK(amount>0),
        method text, captured_at timestamptz, needs_review boolean NOT NULL DEFAULT false
      );
      CREATE FUNCTION settle_served_advance() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM online_orders WHERE tenant_id=NEW.tenant_id AND outlet_id=NEW.outlet_id
          AND order_id=NEW.order_id AND payment_deadline IS NOT NULL AND payment_status='confirmed') THEN RETURN NEW; END IF;
        PERFORM id FROM orders WHERE id=NEW.order_id FOR UPDATE;
        IF NOT EXISTS(SELECT 1 FROM kots WHERE order_id=NEW.order_id AND NOT is_void_kot AND status<>'served') THEN
          UPDATE orders SET status='settled',updated_at=now() WHERE id=NEW.order_id AND status NOT IN ('void','settled') AND paid_paise=total_paise;
          IF FOUND THEN
            UPDATE tables SET active_order_id=NULL,status='free' WHERE active_order_id=NEW.order_id;
            UPDATE online_orders SET online_status='completed',updated_at=now() WHERE order_id=NEW.order_id;
          END IF;
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER settle_served_advance AFTER UPDATE OF status ON kots
        FOR EACH ROW WHEN (NEW.status='served' AND NOT NEW.is_void_kot) EXECUTE FUNCTION settle_served_advance();
    `);
  }
  async down(q:QueryRunner) {
    await q.query(`
      DROP TRIGGER settle_served_advance ON kots;
      DROP FUNCTION settle_served_advance();
      DROP TABLE booking_payments;
      ALTER TABLE online_orders DROP COLUMN slot_minutes, DROP COLUMN payment_deadline;
      ALTER TABLE online_menu_settings DROP COLUMN booking_policy;
    `);
  }
}
