import {MigrationInterface, QueryRunner} from 'typeorm';

export class BookingRefunds1700000000023 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
      ALTER TABLE razorpay_accounts RENAME TO legacy_razorpay_accounts;
      CREATE TABLE razorpay_accounts (
        LIKE legacy_razorpay_accounts INCLUDING DEFAULTS,
        outlet_id uuid NOT NULL REFERENCES outlets(id),
        FOREIGN KEY(tenant_id) REFERENCES tenants(id),
        CONSTRAINT outlet_payment_account PRIMARY KEY(tenant_id,outlet_id)
      );
      CREATE TABLE previous_payment_keys (
        LIKE razorpay_accounts INCLUDING DEFAULTS,
        PRIMARY KEY(tenant_id,outlet_id,key_id)
      );
      -- Only historical payments may use old credentials. No outlet is enrolled by default.
      INSERT INTO previous_payment_keys SELECT DISTINCT a.*,o.outlet_id FROM legacy_razorpay_accounts a
      JOIN online_orders o ON o.tenant_id=a.tenant_id JOIN booking_payments p ON p.online_id=o.id AND p.key_id=a.key_id;
      CREATE FUNCTION retain_payment_key() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO previous_payment_keys SELECT OLD.*
        ON CONFLICT (tenant_id,outlet_id,key_id) DO UPDATE SET
          encrypted_key_secret=EXCLUDED.encrypted_key_secret,encrypted_webhook_secret=EXCLUDED.encrypted_webhook_secret;
        RETURN NEW;
      END $$;
      CREATE TRIGGER retain_payment_key BEFORE UPDATE ON razorpay_accounts
        FOR EACH ROW WHEN (OLD.key_id<>NEW.key_id AND OLD.last_verified_at IS NOT NULL)
        EXECUTE FUNCTION retain_payment_key();
      ALTER TABLE booking_payments ADD COLUMN refund_id text UNIQUE,
        ADD COLUMN retry_at timestamptz, ADD COLUMN attempts integer NOT NULL DEFAULT 0;
      CREATE INDEX refund_queue ON booking_payments(retry_at) WHERE retry_at IS NOT NULL;
    `);
  }
  async down() { throw new Error('Restore a verified backup to preserve payment credentials and refunds'); }
}
