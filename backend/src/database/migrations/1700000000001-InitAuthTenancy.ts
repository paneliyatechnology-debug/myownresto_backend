import { MigrationInterface, QueryRunner } from 'typeorm';

export class InitAuthTenancy1700000000001 implements MigrationInterface {
  name = 'InitAuthTenancy1700000000001';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "pgcrypto"`);

    await queryRunner.query(`
      CREATE TABLE "tenants" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "business_name" varchar(160) NOT NULL,
        "owner_name" varchar(120) NOT NULL,
        "owner_phone" varchar(20) NOT NULL UNIQUE,
        "gstin" varchar(15),
        "is_active" boolean NOT NULL DEFAULT true,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "outlets" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "name" varchar(160) NOT NULL,
        "code" varchar(32) NOT NULL,
        "address" text,
        "phone" varchar(20),
        "gstin" varchar(15),
        "is_active" boolean NOT NULL DEFAULT true,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        UNIQUE ("tenant_id", "code")
      )
    `);
    await queryRunner.query(`CREATE INDEX "idx_outlets_tenant" ON "outlets" ("tenant_id")`);

    await queryRunner.query(`
      CREATE TABLE "roles" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid REFERENCES "outlets"("id") ON DELETE SET NULL,
        "name" varchar(40) NOT NULL,
        "description" varchar(200),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        UNIQUE ("tenant_id", "name")
      )
    `);
    await queryRunner.query(`CREATE INDEX "idx_roles_tenant" ON "roles" ("tenant_id")`);

    await queryRunner.query(`
      CREATE TABLE "permissions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid REFERENCES "outlets"("id") ON DELETE SET NULL,
        "role_id" uuid NOT NULL REFERENCES "roles"("id") ON DELETE CASCADE,
        "key" varchar(64) NOT NULL,
        "allowed" boolean NOT NULL DEFAULT true,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        UNIQUE ("tenant_id", "role_id", "key")
      )
    `);
    await queryRunner.query(`CREATE INDEX "idx_permissions_tenant_role" ON "permissions" ("tenant_id", "role_id")`);

    await queryRunner.query(`
      CREATE TABLE "users" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "role_id" uuid NOT NULL REFERENCES "roles"("id"),
        "name" varchar(120) NOT NULL,
        "phone" varchar(20),
        "pin_hash" varchar(120),
        "is_active" boolean NOT NULL DEFAULT true,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`CREATE INDEX "idx_users_tenant_outlet" ON "users" ("tenant_id", "outlet_id")`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_users_tenant_phone" ON "users" ("tenant_id", "phone") WHERE "phone" IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE "devices" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "name" varchar(120) NOT NULL,
        "device_fingerprint" varchar(128) NOT NULL,
        "platform" varchar(32) NOT NULL DEFAULT 'pos',
        "license_state" varchar(24) NOT NULL DEFAULT 'trial',
        "last_seen_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        UNIQUE ("tenant_id", "device_fingerprint")
      )
    `);
    await queryRunner.query(`CREATE INDEX "idx_devices_tenant_outlet" ON "devices" ("tenant_id", "outlet_id")`);

    await queryRunner.query(`
      CREATE TABLE "refresh_tokens" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "device_id" uuid REFERENCES "devices"("id") ON DELETE SET NULL,
        "token_hash" varchar(128) NOT NULL,
        "expires_at" timestamptz NOT NULL,
        "revoked_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`CREATE INDEX "idx_refresh_tokens_user" ON "refresh_tokens" ("tenant_id", "user_id")`);

    await queryRunner.query(`
      CREATE TABLE "otp_codes" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid NOT NULL REFERENCES "outlets"("id") ON DELETE CASCADE,
        "phone" varchar(20) NOT NULL,
        "code_hash" varchar(128) NOT NULL,
        "expires_at" timestamptz NOT NULL,
        "consumed_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`CREATE INDEX "idx_otp_codes_phone" ON "otp_codes" ("tenant_id", "phone")`);

    await queryRunner.query(`
      CREATE TABLE "audit_logs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
        "outlet_id" uuid REFERENCES "outlets"("id") ON DELETE SET NULL,
        "user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
        "device_id" uuid REFERENCES "devices"("id") ON DELETE SET NULL,
        "action" varchar(80) NOT NULL,
        "resource" varchar(80) NOT NULL,
        "resource_id" varchar(80),
        "metadata" jsonb,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`CREATE INDEX "idx_audit_logs_tenant_created" ON "audit_logs" ("tenant_id", "created_at")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "audit_logs"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "otp_codes"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "refresh_tokens"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "devices"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "users"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "permissions"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "roles"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "outlets"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "tenants"`);
  }
}
