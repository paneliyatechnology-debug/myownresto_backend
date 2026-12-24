import {MigrationInterface,QueryRunner} from 'typeorm';

export class PlanFeatures1700000000028 implements MigrationInterface {
  async up(q:QueryRunner){
    await q.query(`
      ALTER TABLE saas_prices ADD features jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(features)='array');
      ALTER TABLE saas_policy ADD free_features jsonb NOT NULL DEFAULT
        '["home","pos","orders","menu","tables","kds","reports","adstudio","settings","staff","roles"]';
      UPDATE saas_prices SET features=(SELECT free_features FROM saas_policy)
        || '["inventory","cloud_backup","accounting","expenses","online_orders","bookings"]'::jsonb
        || CASE WHEN base_tier='enterprise' THEN '["multi_outlet","aggregators","loyalty","kiosk","ai"]'::jsonb ELSE '[]'::jsonb END;
      CREATE FUNCTION apply_plan_features() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.plan_code='free' THEN
          SELECT free_features INTO NEW.entitlements FROM saas_policy;
        ELSE
          NEW.requires_payment:=true;
          SELECT features INTO NEW.entitlements FROM saas_prices WHERE plan_code=NEW.plan_code FOR SHARE;
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER set_plan_features BEFORE INSERT OR UPDATE OF plan_code,entitlements ON subscriptions
        FOR EACH ROW EXECUTE FUNCTION apply_plan_features();
      UPDATE subscriptions SET entitlements='[]';
    `);
  }
  async down(){throw new Error('Restore pre-feature backup to retain licence settings');}
}
