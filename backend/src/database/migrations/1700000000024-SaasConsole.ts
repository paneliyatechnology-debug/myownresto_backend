import { MigrationInterface, QueryRunner } from 'typeorm';

export class SaasConsole1700000000024 implements MigrationInterface {
  async up(q:QueryRunner) {
    await q.query(`
      CREATE TABLE saas_prices (
        plan_code text PRIMARY KEY CHECK(plan_code IN ('pro','enterprise')),
        monthly int NOT NULL CHECK(monthly BETWEEN 100 AND 100000000),
        yearly int NOT NULL CHECK(yearly BETWEEN 100 AND 100000000),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO saas_prices(plan_code,monthly,yearly) VALUES ('pro',49900,499000),('enterprise',99900,999000);
      ALTER TABLE subscriptions ADD COLUMN is_test boolean NOT NULL DEFAULT false;
      CREATE TABLE platform_events(id bigserial PRIMARY KEY,action text NOT NULL,details jsonb NOT NULL,created_at timestamptz DEFAULT now());
      CREATE UNIQUE INDEX subscription_provider_order ON subscription_checkout_attempts(razorpay_order_id);
    `);
  }
  async down(){throw new Error('Preserve billing history and licence mode. Restore from backup.');}
}
