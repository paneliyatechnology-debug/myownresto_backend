import { MigrationInterface, QueryRunner } from 'typeorm';

export class InitMenuManagement1700000000002 implements MigrationInterface {
  name = 'InitMenuManagement1700000000002';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "categories" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "name" varchar(120) NOT NULL,
        "sort_order" int NOT NULL DEFAULT 0,
        "is_active" boolean NOT NULL DEFAULT true,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "deleted_at" timestamptz
      )
    `);
    await queryRunner.query(`CREATE INDEX "idx_categories_tenant" ON "categories" ("tenant_id", "updated_at")`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_categories_unique_active" ON "categories" ("tenant_id", "outlet_id", "name") WHERE "deleted_at" IS NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE "items" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "category_id" uuid NOT NULL REFERENCES "categories"("id") ON DELETE CASCADE,
        "name" varchar(160) NOT NULL,
        "description" text,
        "dietary_type" varchar(16) NOT NULL DEFAULT 'veg',
        "base_price_paise" int NOT NULL,
        "gst_rate" int NOT NULL DEFAULT 5,
        "gst_mode" varchar(16) NOT NULL DEFAULT 'exclusive',
        "hsn_code" varchar(16),
        "barcode" varchar(64),
        "image_url" text,
        "kitchen_station" varchar(48) NOT NULL DEFAULT 'main',
        "is_available" boolean NOT NULL DEFAULT true,
        "translations" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "deleted_at" timestamptz
      )
    `);
    await queryRunner.query(`CREATE INDEX "idx_items_tenant_updated" ON "items" ("tenant_id", "updated_at")`);
    await queryRunner.query(`CREATE INDEX "idx_items_category" ON "items" ("tenant_id", "category_id")`);

    await queryRunner.query(`
      CREATE TABLE "item_variants" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "item_id" uuid NOT NULL REFERENCES "items"("id") ON DELETE CASCADE,
        "name" varchar(64) NOT NULL,
        "price_paise" int NOT NULL,
        "is_default" boolean NOT NULL DEFAULT false,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "deleted_at" timestamptz
      )
    `);
    await queryRunner.query(`CREATE INDEX "idx_variants_item" ON "item_variants" ("tenant_id", "item_id")`);

    await queryRunner.query(`
      CREATE TABLE "item_addons" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "item_id" uuid NOT NULL REFERENCES "items"("id") ON DELETE CASCADE,
        "group_name" varchar(64) NOT NULL,
        "name" varchar(80) NOT NULL,
        "price_paise" int NOT NULL DEFAULT 0,
        "is_required" boolean NOT NULL DEFAULT false,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "deleted_at" timestamptz
      )
    `);
    await queryRunner.query(`CREATE INDEX "idx_addons_item" ON "item_addons" ("tenant_id", "item_id")`);

    await queryRunner.query(`
      CREATE TABLE "outlet_price_overrides" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "item_id" uuid NOT NULL REFERENCES "items"("id") ON DELETE CASCADE,
        "price_paise" int NOT NULL,
        "is_available" boolean NOT NULL DEFAULT true,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        UNIQUE ("tenant_id", "outlet_id", "item_id")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "happy_hour_rules" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "item_id" uuid NOT NULL REFERENCES "items"("id") ON DELETE CASCADE,
        "label" varchar(80) NOT NULL,
        "promo_price_paise" int NOT NULL,
        "start_time" varchar(5) NOT NULL,
        "end_time" varchar(5) NOT NULL,
        "days_of_week" varchar(32) NOT NULL DEFAULT '1,2,3,4,5,6,7',
        "is_active" boolean NOT NULL DEFAULT true,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`CREATE INDEX "idx_happy_hour_tenant" ON "happy_hour_rules" ("tenant_id", "outlet_id", "updated_at")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "happy_hour_rules"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "outlet_price_overrides"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "item_addons"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "item_variants"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "items"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "categories"`);
  }
}
