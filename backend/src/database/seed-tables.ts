import { AppDataSource } from './data-source';
import { TenantEntity } from '../modules/auth/entities/tenant.entity';
import { OutletEntity } from '../modules/auth/entities/outlet.entity';
import { AreaEntity } from '../modules/orders/entities/area.entity';
import { TableEntity } from '../modules/orders/entities/table.entity';

async function seedTables() {
  await AppDataSource.initialize();

  await AppDataSource.transaction(async (manager) => {
    const tenant = await manager.findOne(TenantEntity, {
      where: { ownerPhone: '+919876543210' },
    });
    if (!tenant) {
      throw new Error('Run npm run seed first');
    }

    const outlets = await manager.find(OutletEntity, {
      where: { tenantId: tenant.id },
      order: { createdAt: 'ASC' },
    });
    const mainOutlet = outlets[0];

    const existing = await manager.count(TableEntity, {
      where: { tenantId: tenant.id, outletId: mainOutlet.id },
    });
    if (existing > 0) {
      console.log('Tables already seeded for outlet:', mainOutlet.id);
      return;
    }

    const indoor = await manager.save(
      manager.create(AreaEntity, {
        tenantId: tenant.id,
        outletId: mainOutlet.id,
        name: 'Indoor AC',
        sortOrder: 1,
      }),
    );

    const patio = await manager.save(
      manager.create(AreaEntity, {
        tenantId: tenant.id,
        outletId: mainOutlet.id,
        name: 'Garden Patio',
        sortOrder: 2,
      }),
    );

    const tables = [
      { areaId: indoor.id, code: 'T1', name: 'Table 1', capacity: 4 },
      { areaId: indoor.id, code: 'T2', name: 'Table 2', capacity: 4 },
      { areaId: indoor.id, code: 'T3', name: 'Table 3', capacity: 6 },
      { areaId: indoor.id, code: 'T4', name: 'Table 4', capacity: 2 },
      { areaId: patio.id, code: 'P1', name: 'Patio 1', capacity: 4 },
      { areaId: patio.id, code: 'P2', name: 'Patio 2', capacity: 6 },
    ];

    for (const t of tables) {
      await manager.save(
        manager.create(TableEntity, {
          tenantId: tenant.id,
          outletId: mainOutlet.id,
          ...t,
          status: 'free',
        }),
      );
    }

    console.log('Seeded 6 tables for outlet:', mainOutlet.id);
  });

  await AppDataSource.destroy();
}

seedTables().catch((err) => {
  console.error('Table seed failed:', err);
  process.exit(1);
});
