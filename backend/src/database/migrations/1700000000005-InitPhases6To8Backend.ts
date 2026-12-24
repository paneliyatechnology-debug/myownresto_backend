import { MigrationInterface, QueryRunner } from 'typeorm';

export class InitPhases6To8Backend1700000000005 implements MigrationInterface {
  name = 'InitPhases6To8Backend1700000000005';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Orders source column (POS vs QR Menu vs Online Menu)
    await queryRunner.query(`
      ALTER TABLE "orders"
      ADD COLUMN IF NOT EXISTS "source" varchar(24) NOT NULL DEFAULT 'pos'
    `);

    // 1. Accounting Tables
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "acc_accounts" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL,
        "code" varchar(20) NOT NULL,
        "name" varchar(120) NOT NULL,
        "category" varchar(24) NOT NULL,
        "is_active" boolean NOT NULL DEFAULT true,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_acc_accounts_tenant_code"
      ON "acc_accounts" ("tenant_id", "code")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "acc_financial_periods" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL,
        "name" varchar(64) NOT NULL,
        "fiscal_year" varchar(16) NOT NULL,
        "start_date" varchar(10) NOT NULL,
        "end_date" varchar(10) NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'open',
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "acc_journal_entries" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL,
        "outlet_id" uuid NOT NULL,
        "entry_number" varchar(40) NOT NULL,
        "idempotency_key" varchar(120) NOT NULL,
        "posting_date" varchar(10) NOT NULL,
        "period_id" uuid,
        "source_type" varchar(32) NOT NULL,
        "source_id" varchar(80),
        "description" varchar(240) NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'posted',
        "total_debit_paise" int NOT NULL,
        "total_credit_paise" int NOT NULL,
        "created_by" varchar(80),
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_acc_journals_tenant_idem"
      ON "acc_journal_entries" ("tenant_id", "idempotency_key")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "acc_journal_lines" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "journal_id" uuid NOT NULL REFERENCES "acc_journal_entries"("id") ON DELETE CASCADE,
        "account_id" uuid NOT NULL REFERENCES "acc_accounts"("id"),
        "debit_paise" int NOT NULL DEFAULT 0,
        "credit_paise" int NOT NULL DEFAULT 0,
        "memo" varchar(180)
      )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "acc_cash_drawer_sessions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL,
        "outlet_id" uuid NOT NULL,
        "opened_by" varchar(80) NOT NULL,
        "opened_at" timestamptz NOT NULL DEFAULT now(),
        "opening_cash_paise" int NOT NULL DEFAULT 0,
        "expected_cash_paise" int NOT NULL DEFAULT 0,
        "actual_cash_paise" int,
        "variance_paise" int,
        "variance_reason" varchar(200),
        "status" varchar(16) NOT NULL DEFAULT 'open',
        "closed_at" timestamptz,
        "closed_by" varchar(80)
      )
    `);

    // 2. Multi-Outlet Hierarchy & Transfers
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "mo_organizations" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL,
        "name" varchar(120) NOT NULL,
        "code" varchar(32) NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'active',
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "mo_brands" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL,
        "organization_id" uuid NOT NULL,
        "name" varchar(120) NOT NULL,
        "code" varchar(32) NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'active',
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "mo_terminals" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL,
        "outlet_id" uuid NOT NULL,
        "terminal_code" varchar(40) NOT NULL,
        "name" varchar(100) NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'active',
        "last_seen_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_mo_terminals_tenant_code"
      ON "mo_terminals" ("tenant_id", "terminal_code")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "mo_transfers" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL,
        "transfer_number" varchar(40) NOT NULL,
        "source_outlet_id" uuid NOT NULL,
        "destination_outlet_id" uuid NOT NULL,
        "status" varchar(24) NOT NULL DEFAULT 'draft',
        "lines" jsonb NOT NULL DEFAULT '[]',
        "requested_by" varchar(80) NOT NULL,
        "approved_by" varchar(80),
        "dispatched_by" varchar(80),
        "received_by" varchar(80),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_mo_transfers_tenant_num"
      ON "mo_transfers" ("tenant_id", "transfer_number")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "mo_audit_logs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL,
        "outlet_id" uuid,
        "user_id" varchar(80) NOT NULL,
        "entity_type" varchar(48) NOT NULL,
        "entity_id" varchar(80) NOT NULL,
        "action" varchar(64) NOT NULL,
        "payload" jsonb NOT NULL DEFAULT '{}',
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    // 3. QR Menu & Online Ordering
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "qr_codes" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL,
        "outlet_id" uuid NOT NULL,
        "qr_token" varchar(64) NOT NULL,
        "outlet_slug" varchar(80) NOT NULL,
        "qr_type" varchar(24) NOT NULL,
        "label" varchar(120) NOT NULL,
        "table_id" uuid,
        "table_code" varchar(32),
        "status" varchar(16) NOT NULL DEFAULT 'active',
        "scan_count" int NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_qr_codes_token"
      ON "qr_codes" ("qr_token")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "online_menu_settings" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL,
        "outlet_id" uuid NOT NULL,
        "outlet_slug" varchar(80) NOT NULL,
        "display_name" varchar(120) NOT NULL,
        "description" text,
        "brand_color" varchar(16) NOT NULL DEFAULT '#ea580c',
        "location_text" varchar(200),
        "contact_phone" varchar(32),
        "opening_hours_text" varchar(80),
        "online_ordering_enabled" boolean NOT NULL DEFAULT true,
        "qr_ordering_enabled" boolean NOT NULL DEFAULT true,
        "dine_in_enabled" boolean NOT NULL DEFAULT true,
        "takeaway_enabled" boolean NOT NULL DEFAULT true,
        "pickup_enabled" boolean NOT NULL DEFAULT true,
        "delivery_enabled" boolean NOT NULL DEFAULT false,
        "guest_checkout_enabled" boolean NOT NULL DEFAULT true,
        "min_order_paise" int NOT NULL DEFAULT 0,
        "max_order_paise" int NOT NULL DEFAULT 5000000,
        "estimated_prep_minutes" int NOT NULL DEFAULT 20,
        "allow_cancel_before_preparing" boolean NOT NULL DEFAULT true,
        "enabled_payment_methods" jsonb NOT NULL DEFAULT '["cash_at_outlet","pay_at_pickup","upi","online_gateway"]',
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_online_menu_settings_outlet"
      ON "online_menu_settings" ("outlet_id")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "online_orders" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL,
        "outlet_id" uuid NOT NULL,
        "order_id" uuid NOT NULL,
        "order_number" varchar(40) NOT NULL,
        "tracking_token" varchar(64) NOT NULL,
        "source" varchar(24) NOT NULL,
        "order_type" varchar(24) NOT NULL,
        "table_id" uuid,
        "table_code" varchar(32),
        "qr_token" varchar(64),
        "customer_id" uuid,
        "customer_name" varchar(120) NOT NULL,
        "customer_phone" varchar(32) NOT NULL,
        "customer_email" varchar(120),
        "customer_notes" text,
        "delivery_address" text,
        "coupon_code" varchar(40),
        "coupon_discount_paise" int NOT NULL DEFAULT 0,
        "subtotal_paise" int NOT NULL DEFAULT 0,
        "discount_paise" int NOT NULL DEFAULT 0,
        "tax_paise" int NOT NULL DEFAULT 0,
        "total_paise" int NOT NULL DEFAULT 0,
        "payment_method" varchar(32) NOT NULL,
        "payment_status" varchar(24) NOT NULL DEFAULT 'pending',
        "online_status" varchar(24) NOT NULL DEFAULT 'pending',
        "items_snapshot" jsonb NOT NULL DEFAULT '[]',
        "idempotency_key" varchar(120) NOT NULL,
        "inventory_consumed" boolean NOT NULL DEFAULT false,
        "accounting_posted" boolean NOT NULL DEFAULT false,
        "kot_created" boolean NOT NULL DEFAULT false,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_online_orders_tenant_idem"
      ON "online_orders" ("tenant_id", "idempotency_key")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "online_notifications" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL,
        "outlet_id" uuid NOT NULL,
        "order_id" uuid NOT NULL,
        "channel" varchar(24) NOT NULL,
        "event" varchar(48) NOT NULL,
        "recipient" varchar(120) NOT NULL,
        "message" text NOT NULL,
        "status" varchar(24) NOT NULL DEFAULT 'queued_local',
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "online_notifications"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "online_orders"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "online_menu_settings"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "qr_codes"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "mo_audit_logs"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "mo_transfers"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "mo_terminals"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "mo_brands"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "mo_organizations"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "acc_cash_drawer_sessions"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "acc_journal_lines"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "acc_journal_entries"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "acc_financial_periods"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "acc_accounts"`);
    await queryRunner.query(`ALTER TABLE "orders" DROP COLUMN IF EXISTS "source"`);
  }
}
