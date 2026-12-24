import { MigrationInterface, QueryRunner } from 'typeorm';

export class InitKhataReceivables1700000000006 implements MigrationInterface {
  name = 'InitKhataReceivables1700000000006';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "acc_receivables" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL,
        "outlet_id" uuid NOT NULL,
        "order_id" uuid,
        "customer_id" varchar(80) NOT NULL,
        "customer_name" varchar(120) NOT NULL,
        "invoice_number" varchar(64) NOT NULL,
        "total_paise" int NOT NULL DEFAULT 0,
        "paid_paise" int NOT NULL DEFAULT 0,
        "due_date" varchar(20) NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'open',
        "notes" text,
        "idempotency_key" varchar(120) NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_acc_receivables_tenant_idem"
      ON "acc_receivables" ("tenant_id", "idempotency_key")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_acc_receivables_tenant_customer"
      ON "acc_receivables" ("tenant_id", "customer_id")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "acc_receivable_transactions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL,
        "outlet_id" uuid NOT NULL,
        "receivable_id" uuid NOT NULL,
        "type" varchar(24) NOT NULL,
        "method" varchar(24) NOT NULL DEFAULT 'cash',
        "amount_paise" int NOT NULL,
        "reference" varchar(120),
        "journal_id" uuid,
        "idempotency_key" varchar(120) NOT NULL,
        "created_by" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_acc_receivable_tx_tenant_idem"
      ON "acc_receivable_transactions" ("tenant_id", "idempotency_key")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "acc_receivable_transactions"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "acc_receivables"`);
  }
}
