import { AppDataSource } from './data-source';
import { TenantEntity } from '../modules/auth/entities/tenant.entity';
import { OutletEntity } from '../modules/auth/entities/outlet.entity';
import { CategoryEntity } from '../modules/menu/entities/category.entity';
import { MenuItemEntity } from '../modules/menu/entities/menu-item.entity';
import { ItemVariantEntity } from '../modules/menu/entities/item-variant.entity';
import { ItemAddonEntity } from '../modules/menu/entities/item-addon.entity';
import { HappyHourRuleEntity } from '../modules/menu/entities/happy-hour-rule.entity';
import { OutletPriceOverrideEntity } from '../modules/menu/entities/outlet-price-override.entity';

async function seedMenu() {
  await AppDataSource.initialize();

  await AppDataSource.transaction(async (manager) => {
    const tenant = await manager.findOne(TenantEntity, {
      where: { ownerPhone: '+919876543210' },
    });
    if (!tenant) {
      throw new Error('Run npm run seed first to create demo tenant');
    }

    const outlets = await manager.find(OutletEntity, {
      where: { tenantId: tenant.id },
      order: { createdAt: 'ASC' },
    });
    const mainOutlet = outlets[0];
    const secondOutlet = outlets[1];

    const existingCats = await manager.count(CategoryEntity, {
      where: { tenantId: tenant.id },
    });
    if (existingCats > 0) {
      console.log('Menu already seeded for tenant:', tenant.id);
      return;
    }

    const starters = await manager.save(
      manager.create(CategoryEntity, {
        tenantId: tenant.id,
        outletId: mainOutlet.id,
        name: 'Tandoor Starters',
        sortOrder: 1,
        isActive: true,
      }),
    );

    const mains = await manager.save(
      manager.create(CategoryEntity, {
        tenantId: tenant.id,
        outletId: mainOutlet.id,
        name: 'Curries & Mains',
        sortOrder: 2,
        isActive: true,
      }),
    );

    const beverages = await manager.save(
      manager.create(CategoryEntity, {
        tenantId: tenant.id,
        outletId: mainOutlet.id,
        name: 'Beverages',
        sortOrder: 3,
        isActive: true,
      }),
    );

    const paneerTikka = await manager.save(
      manager.create(MenuItemEntity, {
        tenantId: tenant.id,
        outletId: mainOutlet.id,
        categoryId: starters.id,
        name: 'Paneer Tikka',
        description: 'Char-grilled cottage cheese marinated in spiced yogurt',
        dietaryType: 'veg',
        basePricePaise: 28000,
        gstRate: 5,
        gstMode: 'exclusive',
        hsnCode: '996331',
        kitchenStation: 'tandoor',
        isAvailable: true,
        translations: {},
      }),
    );

    await manager.save([
      manager.create(ItemVariantEntity, {
        tenantId: tenant.id,
        outletId: mainOutlet.id,
        itemId: paneerTikka.id,
        name: 'Half (4 pcs)',
        pricePaise: 18000,
        isDefault: false,
      }),
      manager.create(ItemVariantEntity, {
        tenantId: tenant.id,
        outletId: mainOutlet.id,
        itemId: paneerTikka.id,
        name: 'Full (8 pcs)',
        pricePaise: 28000,
        isDefault: true,
      }),
    ]);

    await manager.save([
      manager.create(ItemAddonEntity, {
        tenantId: tenant.id,
        outletId: mainOutlet.id,
        itemId: paneerTikka.id,
        groupName: 'Spice Level',
        name: 'Medium',
        pricePaise: 0,
        isRequired: true,
      }),
      manager.create(ItemAddonEntity, {
        tenantId: tenant.id,
        outletId: mainOutlet.id,
        itemId: paneerTikka.id,
        groupName: 'Extras',
        name: 'Extra Mint Chutney',
        pricePaise: 2500,
        isRequired: false,
      }),
    ]);

    const butterChicken = await manager.save(
      manager.create(MenuItemEntity, {
        tenantId: tenant.id,
        outletId: mainOutlet.id,
        categoryId: mains.id,
        name: 'Butter Chicken',
        description: 'Tandoori chicken simmered in rich tomato-butter gravy',
        dietaryType: 'non_veg',
        basePricePaise: 36000,
        gstRate: 5,
        gstMode: 'exclusive',
        hsnCode: '996331',
        kitchenStation: 'main',
        isAvailable: true,
        translations: {},
      }),
    );

    const masalaChai = await manager.save(
      manager.create(MenuItemEntity, {
        tenantId: tenant.id,
        outletId: mainOutlet.id,
        categoryId: beverages.id,
        name: 'Masala Chai',
        description: 'Spiced Indian tea brewed with ginger and cardamom',
        dietaryType: 'veg',
        basePricePaise: 6000,
        gstRate: 5,
        gstMode: 'inclusive',
        hsnCode: '996331',
        kitchenStation: 'beverages',
        isAvailable: true,
        translations: {},
      }),
    );

    await manager.save(
      manager.create(HappyHourRuleEntity, {
        tenantId: tenant.id,
        outletId: mainOutlet.id,
        itemId: masalaChai.id,
        label: 'Afternoon Chai Hour',
        promoPricePaise: 4000,
        startTime: '15:00',
        endTime: '18:00',
        daysOfWeek: '1,2,3,4,5',
        isActive: true,
      }),
    );

    if (secondOutlet) {
      await manager.save(
        manager.create(OutletPriceOverrideEntity, {
          tenantId: tenant.id,
          outletId: secondOutlet.id,
          itemId: butterChicken.id,
          pricePaise: 39000,
          isAvailable: true,
        }),
      );
    }

    console.log('Menu seeded for tenant:', tenant.id);
  });

  await AppDataSource.destroy();
}

seedMenu().catch((err) => {
  console.error('Menu seed failed:', err);
  process.exit(1);
});
