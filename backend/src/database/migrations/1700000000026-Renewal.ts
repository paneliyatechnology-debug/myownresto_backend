import { MigrationInterface, QueryRunner } from 'typeorm';

export class Renewal1700000000026 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
      ALTER TABLE subscription_checkout_attempts
        ADD COLUMN mandate_id text UNIQUE, ADD COLUMN provider_plan text,
        ADD COLUMN mandate_status text, ADD COLUMN next_charge timestamptz,
        ADD COLUMN checked_at timestamptz;
      DROP INDEX uq_subscription_pending_checkout;
      CREATE UNIQUE INDEX uq_subscription_pending_checkout ON subscription_checkout_attempts(tenant_id)
        WHERE state IN ('creating','created','recurring');
      CREATE INDEX renewal_due ON subscription_checkout_attempts(checked_at) WHERE state='recurring';
    `);
  }
  async down() { throw new Error('Preserve recurring mandate and payment history.'); }
}
