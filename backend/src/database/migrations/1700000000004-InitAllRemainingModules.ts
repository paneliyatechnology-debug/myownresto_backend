import { MigrationInterface, QueryRunner } from 'typeorm';

export class InitAllRemainingModules1700000000004 implements MigrationInterface {
  name = 'InitAllRemainingModules1700000000004';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Cash Shifts
    await queryRunner.query(`
      CREATE TABLE "cash_shifts" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "cashier_id" uuid NOT NULL REFERENCES "users"("id"),
        "opening_paise" int NOT NULL DEFAULT 0,
        "cash_sales_paise" int NOT NULL DEFAULT 0,
        "cash_in_paise" int NOT NULL DEFAULT 0,
        "cash_out_paise" int NOT NULL DEFAULT 0,
        "expected_paise" int NOT NULL DEFAULT 0,
        "actual_paise" int,
        "variance_paise" int,
        "status" varchar(16) NOT NULL DEFAULT 'open',
        "opened_at" timestamptz NOT NULL DEFAULT now(),
        "closed_at" timestamptz
      )
    `);

    // 2. Inventory & Recipes
    await queryRunner.query(`
      CREATE TABLE "ingredients" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "name" varchar(120) NOT NULL,
        "sku" varchar(48),
        "unit" varchar(16) NOT NULL DEFAULT 'g',
        "cost_per_unit_paise" int NOT NULL DEFAULT 0,
        "reorder_level" int NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "stock_movements" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "ingredient_id" uuid NOT NULL REFERENCES "ingredients"("id") ON DELETE CASCADE,
        "movement_type" varchar(24) NOT NULL,
        "delta_qty" int NOT NULL,
        "reference_id" varchar(80),
        "reason" varchar(200),
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`CREATE INDEX "idx_stock_movements_ing" ON "stock_movements" ("tenant_id", "ingredient_id")`);

    await queryRunner.query(`
      CREATE TABLE "recipes" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "item_id" uuid NOT NULL REFERENCES "items"("id") ON DELETE CASCADE,
        "portion_size" varchar(40) NOT NULL DEFAULT '1 serving',
        "instructions" text,
        "items" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        UNIQUE ("tenant_id", "outlet_id", "item_id")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "suppliers" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "name" varchar(140) NOT NULL,
        "phone" varchar(20),
        "gstin" varchar(15),
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "purchase_orders" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "supplier_id" uuid NOT NULL REFERENCES "suppliers"("id"),
        "po_number" varchar(32) NOT NULL,
        "status" varchar(24) NOT NULL DEFAULT 'draft',
        "total_paise" int NOT NULL DEFAULT 0,
        "items" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    // 3. CRM, Loyalty & Wallets
    await queryRunner.query(`
      CREATE TABLE "customers" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "name" varchar(120) NOT NULL,
        "phone" varchar(20) NOT NULL,
        "email" varchar(120),
        "birthday" varchar(10),
        "anniversary" varchar(10),
        "tier" varchar(24) NOT NULL DEFAULT 'silver',
        "total_visits" int NOT NULL DEFAULT 0,
        "lifetime_spend_paise" int NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        UNIQUE ("tenant_id", "phone")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "loyalty_ledger" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "customer_id" uuid NOT NULL REFERENCES "customers"("id") ON DELETE CASCADE,
        "delta_points" int NOT NULL,
        "reason" varchar(120) NOT NULL,
        "order_id" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "wallet_ledger" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "customer_id" uuid NOT NULL REFERENCES "customers"("id") ON DELETE CASCADE,
        "delta_paise" int NOT NULL,
        "reason" varchar(120) NOT NULL,
        "order_id" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    // 4. Expenses & Staff Tasks
    await queryRunner.query(`
      CREATE TABLE "expenses" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "category" varchar(64) NOT NULL,
        "amount_paise" int NOT NULL,
        "notes" text,
        "expense_date" varchar(10) NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "staff_tasks" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "title" varchar(160) NOT NULL,
        "checklist_type" varchar(32) NOT NULL DEFAULT 'opening',
        "assigned_to" uuid REFERENCES "users"("id") ON DELETE SET NULL,
        "due_time" varchar(16),
        "is_completed" boolean NOT NULL DEFAULT false,
        "completed_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    // 5. Waitlist, Reservations & Aggregators
    await queryRunner.query(`
      CREATE TABLE "waitlist_entries" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "guest_name" varchar(120) NOT NULL,
        "phone" varchar(20) NOT NULL,
        "party_size" int NOT NULL,
        "status" varchar(24) NOT NULL DEFAULT 'waiting',
        "assigned_table_id" uuid REFERENCES "tables"("id") ON DELETE SET NULL,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "reservations" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "guest_name" varchar(120) NOT NULL,
        "phone" varchar(20) NOT NULL,
        "party_size" int NOT NULL,
        "reserved_at" timestamptz NOT NULL,
        "table_id" uuid REFERENCES "tables"("id") ON DELETE SET NULL,
        "status" varchar(24) NOT NULL DEFAULT 'confirmed',
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "aggregator_orders" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "provider" varchar(24) NOT NULL,
        "external_order_id" varchar(80) NOT NULL,
        "status" varchar(24) NOT NULL DEFAULT 'pending',
        "raw_payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "unmapped_items" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "internal_order_id" uuid REFERENCES "orders"("id") ON DELETE SET NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        UNIQUE ("tenant_id", "provider", "external_order_id")
      )
    `);

    // 6. AdStudio (Coupons, Campaigns, Signage) & AI Logs
    await queryRunner.query(`
      CREATE TABLE "coupons" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "code" varchar(40) NOT NULL,
        "discount_type" varchar(16) NOT NULL,
        "discount_value" int NOT NULL,
        "min_bill_paise" int NOT NULL DEFAULT 0,
        "usage_limit" int NOT NULL DEFAULT 100,
        "used_count" int NOT NULL DEFAULT 0,
        "expires_at" timestamptz,
        "is_active" boolean NOT NULL DEFAULT true,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        UNIQUE ("tenant_id", "code")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "campaigns" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "name" varchar(140) NOT NULL,
        "channel" varchar(24) NOT NULL,
        "segment" varchar(40) NOT NULL,
        "message_text" text NOT NULL,
        "status" varchar(24) NOT NULL DEFAULT 'draft',
        "sent_count" int NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "ai_logs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
        "feature" varchar(48) NOT NULL,
        "prompt" text NOT NULL,
        "response" text NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    // 7. SaaS Subscriptions
    await queryRunner.query(`
      CREATE TABLE "subscriptions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL UNIQUE REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "plan_code" varchar(24) NOT NULL DEFAULT 'free',
        "status" varchar(24) NOT NULL DEFAULT 'trial',
        "entitlements" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "renews_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const tables = [
      'subscriptions', 'ai_logs', 'campaigns', 'coupons', 'aggregator_orders',
      'reservations', 'waitlist_entries', 'staff_tasks', 'expenses',
      'wallet_ledger', 'loyalty_ledger', 'customers', 'purchase_orders',
      'suppliers', 'recipes', 'stock_movements', 'ingredients', 'cash_shifts',
    ];
    for (const t of tables) {
      await queryRunner.query(`DROP TABLE IF EXISTS "${t}"`);
    }
  }
}
