import * as bcrypt from 'bcryptjs';
import { AppDataSource } from './data-source';
import { TenantEntity } from '../modules/auth/entities/tenant.entity';
import { OutletEntity } from '../modules/auth/entities/outlet.entity';
import { RoleEntity } from '../modules/auth/entities/role.entity';
import { PermissionEntity } from '../modules/auth/entities/permission.entity';
import { UserEntity } from '../modules/auth/entities/user.entity';
import { DeviceEntity } from '../modules/auth/entities/device.entity';
import { AuditLogEntity } from '../modules/auth/entities/audit-log.entity';
import {
  DEFAULT_ROLE_PERMISSIONS,
  PermissionKey,
  RoleName,
} from '../modules/auth/constants/permissions.constant';

async function seed() {
  await AppDataSource.initialize();

  await AppDataSource.transaction(async (manager) => {
    const existing = await manager.findOne(TenantEntity, {
      where: { ownerPhone: '+919876543210' },
    });
    if (existing) {
      console.log('Seed data already exists for tenant:', existing.id);
      return;
    }

    const tenant = await manager.save(
      manager.create(TenantEntity, {
        businessName: 'Spice Garden Hospitality',
        ownerName: 'Aarav Mehta',
        ownerPhone: '+919876543210',
        gstin: '27AABCS1429B1ZB',
        isActive: true,
      }),
    );

    const mainOutlet = await manager.save(
      manager.create(OutletEntity, {
        tenantId: tenant.id,
        name: 'Spice Garden - Indiranagar',
        code: 'SG-IND',
        address: '100 Feet Road, Indiranagar, Bengaluru',
        phone: '+918041234567',
        gstin: tenant.gstin,
        isActive: true,
      }),
    );

    await manager.save(
      manager.create(OutletEntity, {
        tenantId: tenant.id,
        name: 'Spice Garden - Koramangala',
        code: 'SG-KOR',
        address: '80 Feet Road, Koramangala, Bengaluru',
        phone: '+918047654321',
        gstin: tenant.gstin,
        isActive: true,
      }),
    );

    const roleMap = new Map<RoleName, RoleEntity>();
    for (const roleName of Object.values(RoleName)) {
      const role = await manager.save(
        manager.create(RoleEntity, {
          tenantId: tenant.id,
          outletId: mainOutlet.id,
          name: roleName,
          description: `Default ${roleName} role`,
        }),
      );
      roleMap.set(roleName, role);

      const allowedSet = new Set(DEFAULT_ROLE_PERMISSIONS[roleName]);
      const perms = Object.values(PermissionKey).map((key) =>
        manager.create(PermissionEntity, {
          tenantId: tenant.id,
          outletId: mainOutlet.id,
          roleId: role.id,
          key,
          allowed: allowedSet.has(key),
        }),
      );
      await manager.save(perms);
    }

    const staffSeeds: Array<{
      name: string;
      phone: string | null;
      pin: string;
      role: RoleName;
    }> = [
      { name: 'Aarav Mehta', phone: '+919876543210', pin: '1111', role: RoleName.OWNER },
      { name: 'Priya Nair', phone: '+919876543211', pin: '2222', role: RoleName.MANAGER },
      { name: 'Rohan Das', phone: '+919876543212', pin: '3333', role: RoleName.CASHIER },
      { name: 'Vikram Singh', phone: null, pin: '4444', role: RoleName.WAITER },
      { name: 'Chef Kabir', phone: null, pin: '5555', role: RoleName.KITCHEN },
    ];

    for (const s of staffSeeds) {
      const role = roleMap.get(s.role)!;
      await manager.save(
        manager.create(UserEntity, {
          tenantId: tenant.id,
          outletId: mainOutlet.id,
          roleId: role.id,
          name: s.name,
          phone: s.phone,
          pinHash: await bcrypt.hash(s.pin, 10),
          isActive: true,
        }),
      );
    }

    const device = await manager.save(
      manager.create(DeviceEntity, {
        tenantId: tenant.id,
        outletId: mainOutlet.id,
        name: 'Front Counter POS 1',
        deviceFingerprint: 'DEMO-POS-IND-001',
        platform: 'pos',
        licenseState: 'active',
        lastSeenAt: new Date(),
      }),
    );

    await manager.save(
      manager.create(AuditLogEntity, {
        tenantId: tenant.id,
        outletId: mainOutlet.id,
        action: 'seed.completed',
        resource: 'tenant',
        resourceId: tenant.id,
        metadata: { deviceId: device.id },
      }),
    );

    console.log('Seeded tenant:', tenant.id, 'outlet:', mainOutlet.id, 'device:', device.id);
  });

  await AppDataSource.destroy();
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
