import {MigrationInterface, QueryRunner} from 'typeorm';

export class PlanCatalog1700000000027 implements MigrationInterface {
  async up(q:QueryRunner) {
    await q.query(`
      ALTER TABLE saas_prices DROP CONSTRAINT saas_prices_plan_code_check,
        ADD CHECK(plan_code ~ '^[a-z][a-z0-9_-]{1,23}$' AND plan_code <> 'free'),
        ADD display_name varchar(48), ADD base_tier text CHECK(base_tier IN ('pro','enterprise')),
        ADD summary varchar(140) NOT NULL DEFAULT '', ADD published boolean NOT NULL DEFAULT true,
        ADD revision int NOT NULL DEFAULT 1;
      UPDATE saas_prices SET display_name=initcap(plan_code),base_tier=plan_code,
        summary=CASE WHEN plan_code='pro' THEN 'For a growing kitchen' ELSE 'For connected outlets' END;
      ALTER TABLE saas_prices ALTER display_name SET NOT NULL, ALTER base_tier SET NOT NULL;
      CREATE UNIQUE INDEX plan_names ON saas_prices(lower(display_name));
      CREATE TABLE saas_policy(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
        enabled boolean NOT NULL DEFAULT true, days int NOT NULL DEFAULT 7 CHECK(days BETWEEN 1 AND 3650),
        revision int NOT NULL DEFAULT 1);
      INSERT INTO saas_policy DEFAULT VALUES;
      ALTER TABLE subscriptions ADD requires_payment boolean NOT NULL DEFAULT false;
      CREATE FUNCTION record_plan_activity() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.requires_payment OR NEW.plan_code <> 'free' THEN
          INSERT INTO platform_events(action,details)
          SELECT CASE WHEN TG_OP='INSERT' THEN 'signup' ELSE 'subscription' END,
            jsonb_build_object('hotel',business_name,'tenant',NEW.tenant_id,'plan',NEW.plan_code,
              'status',NEW.status,'cycle',NEW.billing_cycle,'expires',NEW.expires_at,'test',NEW.is_test)
          FROM tenants WHERE id=NEW.tenant_id;
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER subscription_activity AFTER INSERT OR UPDATE OF status,plan_code,expires_at
        ON subscriptions FOR EACH ROW EXECUTE FUNCTION record_plan_activity();
    `);
  }
  async down(){throw new Error('Restore the pre-catalog backup to preserve custom licences.');}
}
