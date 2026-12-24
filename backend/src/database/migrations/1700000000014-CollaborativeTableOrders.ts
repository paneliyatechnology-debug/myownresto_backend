import { MigrationInterface, QueryRunner } from 'typeorm';

export class CollaborativeTableOrders1700000000014 implements MigrationInterface {
  name = 'CollaborativeTableOrders1700000000014';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "orders"
        ADD COLUMN IF NOT EXISTS "version" int NOT NULL DEFAULT 1,
        ADD COLUMN IF NOT EXISTS "guest_count" int NOT NULL DEFAULT 2,
        ADD COLUMN IF NOT EXISTS "last_edited_by_user_id" uuid,
        ADD COLUMN IF NOT EXISTS "last_edited_by_name" varchar(120),
        ADD COLUMN IF NOT EXISTS "last_edited_at" timestamptz,
        ADD COLUMN IF NOT EXISTS "cancellation_status" varchar(24) NOT NULL DEFAULT 'none',
        ADD COLUMN IF NOT EXISTS "cancellation_reason" varchar(240),
        ADD COLUMN IF NOT EXISTS "cancellation_requested_by_user_id" uuid,
        ADD COLUMN IF NOT EXISTS "cancellation_requested_by_name" varchar(120),
        ADD COLUMN IF NOT EXISTS "approved_by_user_id" uuid,
        ADD COLUMN IF NOT EXISTS "approved_by_name" varchar(120),
        ADD COLUMN IF NOT EXISTS "approved_at" timestamptz
    `);

    await q.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_orders_active_table"
      ON "orders" ("tenant_id", "outlet_id", "table_id")
      WHERE "order_type" = 'dine_in' AND "table_id" IS NOT NULL AND "status" NOT IN ('settled', 'void')
    `);

    await q.query(`
      ALTER TABLE "order_items"
        ADD COLUMN IF NOT EXISTS "added_by_user_id" uuid,
        ADD COLUMN IF NOT EXISTS "added_by_name" varchar(120),
        ADD COLUMN IF NOT EXISTS "updated_by_user_id" uuid,
        ADD COLUMN IF NOT EXISTS "updated_by_name" varchar(120)
    `);

    await q.query(`
      CREATE TABLE IF NOT EXISTS "order_activities" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "order_id" uuid NOT NULL REFERENCES "orders"("id") ON DELETE CASCADE,
        "table_id" uuid,
        "actor_user_id" uuid,
        "actor_name" varchar(120) NOT NULL,
        "actor_role" varchar(32) NOT NULL,
        "action" varchar(48) NOT NULL,
        "item_id" uuid,
        "item_name" varchar(160),
        "previous_value" jsonb,
        "new_value" jsonb,
        "summary" varchar(280) NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    await q.query(`
      CREATE INDEX IF NOT EXISTS "idx_order_activities_order"
      ON "order_activities" ("tenant_id", "outlet_id", "order_id", "created_at" DESC)
    `);

    await q.query(`
      CREATE INDEX IF NOT EXISTS "idx_order_activities_outlet"
      ON "order_activities" ("tenant_id", "outlet_id", "created_at" DESC)
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "idx_order_activities_outlet"`);
    await q.query(`DROP INDEX IF EXISTS "idx_order_activities_order"`);
    await q.query(`DROP TABLE IF EXISTS "order_activities"`);
    await q.query(`DROP INDEX IF EXISTS "uq_orders_active_table"`);
    await q.query(`
      ALTER TABLE "order_items"
        DROP COLUMN IF EXISTS "added_by_user_id",
        DROP COLUMN IF EXISTS "added_by_name",
        DROP COLUMN IF EXISTS "updated_by_user_id",
        DROP COLUMN IF EXISTS "updated_by_name"
    `);
    await q.query(`
      ALTER TABLE "orders"
        DROP COLUMN IF EXISTS "version",
        DROP COLUMN IF EXISTS "guest_count",
        DROP COLUMN IF EXISTS "last_edited_by_user_id",
        DROP COLUMN IF EXISTS "last_edited_by_name",
        DROP COLUMN IF EXISTS "last_edited_at",
        DROP COLUMN IF EXISTS "cancellation_status",
        DROP COLUMN IF EXISTS "cancellation_reason",
        DROP COLUMN IF EXISTS "cancellation_requested_by_user_id",
        DROP COLUMN IF EXISTS "cancellation_requested_by_name",
        DROP COLUMN IF EXISTS "approved_by_user_id",
        DROP COLUMN IF EXISTS "approved_by_name",
        DROP COLUMN IF EXISTS "approved_at"
    `);
  }
}
