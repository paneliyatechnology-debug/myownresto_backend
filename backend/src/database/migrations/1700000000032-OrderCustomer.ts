import { MigrationInterface, QueryRunner } from 'typeorm';

export class OrderCustomer1700000000032 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query('ALTER TABLE orders ADD COLUMN customer_name varchar(100), ADD COLUMN customer_phone varchar(13)');
  }

  async down(db: QueryRunner) {
    await db.query('ALTER TABLE orders DROP COLUMN customer_name, DROP COLUMN customer_phone');
  }
}
