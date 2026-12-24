import {MigrationInterface, QueryRunner} from 'typeorm';

export class StaffPush1700000000031 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE staff_push (
      endpoint text PRIMARY KEY,
      tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      outlet_id uuid NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      refresh_id uuid NOT NULL REFERENCES refresh_tokens(id) ON DELETE CASCADE,
      keys jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX staff_push_scope ON staff_push(tenant_id,outlet_id,user_id);
    CREATE INDEX staff_push_session ON staff_push(refresh_id)`);
  }
  async down(db: QueryRunner) { await db.query('DROP TABLE staff_push'); }
}
