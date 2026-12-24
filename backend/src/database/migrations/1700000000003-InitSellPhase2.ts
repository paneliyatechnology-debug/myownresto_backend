import { MigrationInterface, QueryRunner } from 'typeorm';

export class InitSellPhaseTwo1700000000003 implements MigrationInterface {
  name = 'InitSellPhaseTwo1700000000003';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "areas" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "name" varchar(80) NOT NULL,
        "sort_order" int NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        UNIQUE ("tenant_id", "outlet_id", "name")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "tables" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "area_id" uuid NOT NULL REFERENCES "areas"("id") ON DELETE CASCADE,
        "code" varchar(32) NOT NULL,
        "name" varchar(64) NOT NULL,
        "capacity" int NOT NULL DEFAULT 4,
        "status" varchar(16) NOT NULL DEFAULT 'free',
        "active_order_id" uuid,
        "merged_into_table_id" uuid REFERENCES "tables"("id") ON DELETE SET NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        UNIQUE ("tenant_id", "outlet_id", "code")
      )
    `);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "idx_tables_tenant_outlet" ON "tables" ("tenant_id", "outlet_id")`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "orders" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "client_order_id" varchar(80) NOT NULL,
        "order_number" varchar(32) NOT NULL,
        "order_type" varchar(16) NOT NULL,
        "table_id" uuid REFERENCES "tables"("id") ON DELETE SET NULL,
        "status" varchar(16) NOT NULL DEFAULT 'open',
        "is_held" boolean NOT NULL DEFAULT false,
        "staff_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
        "device_id" uuid REFERENCES "devices"("id") ON DELETE SET NULL,
        "discount_type" varchar(16) NOT NULL DEFAULT 'none',
        "discount_value" int NOT NULL DEFAULT 0,
        "coupon_code" varchar(40),
        "service_charge_rate" int NOT NULL DEFAULT 0,
        "subtotal_paise" int NOT NULL DEFAULT 0,
        "discount_paise" int NOT NULL DEFAULT 0,
        "service_charge_paise" int NOT NULL DEFAULT 0,
        "gst_paise" int NOT NULL DEFAULT 0,
        "cgst_paise" int NOT NULL DEFAULT 0,
        "sgst_paise" int NOT NULL DEFAULT 0,
        "round_off_paise" int NOT NULL DEFAULT 0,
        "total_paise" int NOT NULL DEFAULT 0,
        "paid_paise" int NOT NULL DEFAULT 0,
        "void_reason" varchar(200),
        "reprint_count" int NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        UNIQUE ("tenant_id", "outlet_id", "client_order_id")
      )
    `);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "idx_orders_tenant_outlet" ON "orders" ("tenant_id", "outlet_id", "created_at")`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "order_items" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "order_id" uuid NOT NULL REFERENCES "orders"("id") ON DELETE CASCADE,
        "item_id" uuid NOT NULL REFERENCES "items"("id"),
        "item_name" varchar(160) NOT NULL,
        "variant_name" varchar(64),
        "kitchen_station" varchar(48) NOT NULL DEFAULT 'main',
        "unit_price_paise" int NOT NULL,
        "quantity" int NOT NULL,
        "gst_rate" int NOT NULL DEFAULT 5,
        "gst_mode" varchar(16) NOT NULL DEFAULT 'exclusive',
        "gst_paise" int NOT NULL DEFAULT 0,
        "total_paise" int NOT NULL DEFAULT 0,
        "notes" varchar(240),
        "kot_sent_qty" int NOT NULL DEFAULT 0,
        "is_voided" boolean NOT NULL DEFAULT false,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "idx_order_items_order" ON "order_items" ("tenant_id", "order_id")`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "kots" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "order_id" uuid NOT NULL REFERENCES "orders"("id") ON DELETE CASCADE,
        "kot_number" varchar(32) NOT NULL,
        "kitchen_station" varchar(48) NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'new',
        "is_void_kot" boolean NOT NULL DEFAULT false,
        "items" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "reprint_count" int NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "idx_kots_tenant_outlet" ON "kots" ("tenant_id", "outlet_id", "created_at")`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "payments" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "order_id" uuid NOT NULL REFERENCES "orders"("id") ON DELETE CASCADE,
        "method" varchar(16) NOT NULL,
        "provider" varchar(32) NOT NULL DEFAULT 'manual',
        "amount_paise" int NOT NULL,
        "tendered_paise" int,
        "change_paise" int NOT NULL DEFAULT 0,
        "refunded_paise" int NOT NULL DEFAULT 0,
        "status" varchar(16) NOT NULL DEFAULT 'captured',
        "provider_ref" varchar(128),
        "upi_qr_payload" text,
        "idempotency_key" varchar(128) NOT NULL,
        "metadata" jsonb,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        UNIQUE ("tenant_id", "idempotency_key")
      )
    `);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "idx_payments_order" ON "payments" ("tenant_id", "order_id")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "payments"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "kots"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "order_items"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "orders"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "tables"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "areas"`);
  }
}
