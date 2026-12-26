import { MigrationInterface, QueryRunner } from 'typeorm';

export class LoginEmail1700000000034 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE users ADD COLUMN email varchar(254)');
    await db.query('CREATE UNIQUE INDEX users_login_email ON users(lower(email)) WHERE email IS NOT NULL');
    await db.query('CREATE INDEX users_login_phone ON users(phone) WHERE is_active');
  }
  async down(db: QueryRunner) {
    await db.query('DROP INDEX users_login_phone');
    await db.query('ALTER TABLE users DROP COLUMN email');
  }
}
