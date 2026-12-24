import {MigrationInterface, QueryRunner} from 'typeorm';

export class SubscriptionTax1700000000030 implements MigrationInterface {
  async up(db:QueryRunner) {
    await db.query(`
      CREATE TABLE subscription_buyers(
        tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
        name varchar(160) NOT NULL, address varchar(240) NOT NULL,
        gstin varchar(15) NOT NULL, state char(2) NOT NULL
      );
      CREATE TABLE subscription_series(
        series varchar(8) PRIMARY KEY, last_number integer NOT NULL CHECK(last_number BETWEEN 1 AND 99999999)
      );
      CREATE UNIQUE INDEX subscription_tax_number ON subscription_payments
        ((payload->'tax'->>'number')) WHERE payload ? 'tax';
    `);
  }
  async down(){throw new Error('Preserve issued invoice numbers and billing profiles');}
}
