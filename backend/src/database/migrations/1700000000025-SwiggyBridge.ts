import { MigrationInterface, QueryRunner } from 'typeorm';

export class SwiggyBridge1700000000025 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`CREATE TABLE swiggy_connections (
      tenant_id uuid NOT NULL REFERENCES tenants(id),
      outlet_id uuid PRIMARY KEY REFERENCES outlets(id),
      restaurant_id text NOT NULL UNIQUE,
      encrypted_secret text NOT NULL,
      enabled boolean NOT NULL DEFAULT false
    );
    CREATE TABLE swiggy_outbox (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      outlet_id uuid NOT NULL REFERENCES swiggy_connections(outlet_id),
      order_id uuid NOT NULL REFERENCES aggregator_orders(id),
      status text NOT NULL,
      attempts int NOT NULL DEFAULT 0,
      next_attempt timestamptz NOT NULL DEFAULT now(),
      delivered_at timestamptz,
      UNIQUE(order_id,status)
    );`);
  }
  async down() { throw new Error('Preserve Swiggy order delivery history'); }
}
