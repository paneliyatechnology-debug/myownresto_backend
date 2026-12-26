import { MigrationInterface, QueryRunner } from 'typeorm';

export class DirectUpi1700000000033 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE outlet_direct_upi (
      tenant_id uuid NOT NULL, outlet_id uuid NOT NULL,
      vpa varchar(100) NOT NULL, payee varchar(80) NOT NULL, enabled boolean NOT NULL,
      PRIMARY KEY (tenant_id,outlet_id)
    )`);
    await db.query("CREATE UNIQUE INDEX direct_upi_utr ON payments(provider_ref) WHERE provider='direct_upi' AND provider_ref IS NOT NULL");
  }
  async down(db: QueryRunner) {
    await db.query('DROP INDEX direct_upi_utr');
    await db.query('DROP TABLE outlet_direct_upi');
  }
}
