import { MigrationInterface, QueryRunner } from 'typeorm';

export class SubscriptionCheckout1700000000013 implements MigrationInterface {
  name = 'SubscriptionCheckout1700000000013';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE subscription_checkout_attempts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES tenants(id), outlet_id uuid NOT NULL REFERENCES outlets(id), subscription_id uuid NOT NULL REFERENCES subscriptions(id), plan_code varchar(24) NOT NULL, billing_cycle varchar(12) NOT NULL, amount_paise int NOT NULL CHECK (amount_paise > 0), key_id varchar(100) NOT NULL, razorpay_order_id varchar(100) UNIQUE, razorpay_payment_id varchar(100) UNIQUE, state varchar(24) NOT NULL DEFAULT 'creating', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`);
    await q.query(`CREATE UNIQUE INDEX uq_subscription_pending_checkout ON subscription_checkout_attempts(tenant_id) WHERE state IN ('creating', 'created')`);
  }
  async down(): Promise<void> { /* Preserve payment evidence. */ }
}
