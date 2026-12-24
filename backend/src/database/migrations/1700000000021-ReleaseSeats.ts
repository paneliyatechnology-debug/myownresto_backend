import { MigrationInterface, QueryRunner } from 'typeorm';

export class ReleaseSeats1700000000021 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
      CREATE FUNCTION finish_table_reservation() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE reservations r SET status='completed',updated_at=now()
          WHERE r.table_id=NEW.id AND r.outlet_id=NEW.outlet_id AND r.status='seated'
            AND (r.online_order_id IS NULL OR EXISTS (SELECT 1 FROM online_orders o WHERE o.id=r.online_order_id AND o.order_id=OLD.active_order_id));
        RETURN NEW;
      END $$;
      CREATE TRIGGER finish_table_reservation AFTER UPDATE OF active_order_id ON tables
        FOR EACH ROW WHEN (OLD.active_order_id IS NOT NULL AND NEW.active_order_id IS NULL)
        EXECUTE FUNCTION finish_table_reservation();
    `);
  }

  async down(q: QueryRunner) {
    await q.query(`
      DROP TRIGGER finish_table_reservation ON tables;
      DROP FUNCTION finish_table_reservation();
    `);
  }
}
