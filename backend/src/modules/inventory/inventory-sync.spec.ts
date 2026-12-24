import { randomUUID } from 'node:crypto';
import { InventoryService } from './inventory.module';
import type { AuthenticatedUser } from '../auth/decorators/auth.decorators';

describe('stock batch queries', () => {
  const actor = { tenantId: randomUUID(), outletId: randomUUID() } as AuthenticatedUser;
  const row = (sku: string) => ({
    id: randomUUID(), sku, name: sku, unit: 'kg', reorderLevel: 0, costPerUnitPaise: 100, isActive: true,
  });
  function setup(existing: object[]) {
    const manager = {
      findOne: jest.fn().mockResolvedValue({ id: actor.outletId }),
      find: jest.fn().mockResolvedValue(existing), insert: jest.fn(), query: jest.fn(),
    };
    const repo = { manager: { transaction: (cb: Function) => cb(manager) } } as any;
    const service = new InventoryService(repo, repo, repo, repo, repo, repo);
    const sync = (ingredients: ReturnType<typeof row>[]) =>
      service.syncStock(actor, { outletId: actor.outletId, ingredients, movements: [] }, true);
    return { sync, manager };
  }

  it('uses one lookup and at most one write per operation for a full mixed batch', async () => {
    const rows = Array.from({ length: 500 }, (_, i) => row('sku-' + i));
    const { sync, manager } = setup([{ ...actor, ...rows[0] }]);
    await sync(rows);
    expect(manager.find).toHaveBeenCalledTimes(1);
    expect(manager.insert).toHaveBeenCalledTimes(1);
    expect(manager.insert.mock.calls[0][1]).toHaveLength(499);
    expect(manager.query).toHaveBeenCalledTimes(1);
    expect(manager.query.mock.calls[0][1].slice(1)).toEqual([actor.tenantId, actor.outletId]);
  });

  it('rejects another outlet and duplicate normalized SKUs before writing', async () => {
    const other = row('test');
    const { sync, manager } = setup([{ ...actor, ...other, outletId: randomUUID() }]);
    await expect(sync([other])).rejects.toThrow('Invalid stock item');
    await expect(sync([row('abc'), row(' ABC ')])).rejects.toThrow('SKU already exists');
    expect(manager.query).not.toHaveBeenCalled();
    expect(manager.insert).not.toHaveBeenCalled();
  });
});
