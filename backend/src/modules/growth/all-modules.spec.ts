import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { RoleName } from '../auth/constants/permissions.constant';
import { ChannelsService } from '../channels/channels.module';
import { CrmService } from '../crm/crm.module';
import { InventoryService } from '../inventory/inventory.module';
import { GrowthService, PLAN_ENTITLEMENTS } from './growth.module';

const mockRepo = () => ({
  createQueryBuilder: () => ({select:jest.fn().mockReturnThis(), where:jest.fn().mockReturnThis(), andWhere:jest.fn().mockReturnThis(),getMany:jest.fn().mockResolvedValue([])}),
  findOne: jest.fn(),
  find: jest.fn().mockResolvedValue([]),
  count: jest.fn().mockResolvedValue(0),
  create: jest.fn((v) => v),
  save: jest.fn(async (v) => ({ id: 'id-1', ...v })),
});

const actor = {
  userId: 'u-1',
  tenantId: 't-1',
  outletId: 'o-1',
  roleId: 'r-1',
  roleName: RoleName.OWNER,
  permissions: [],
};

describe('Remaining Modules (Inventory, CRM, Channels, Growth/SaaS)', () => {
  it('computes stock balance strictly as sum of stock movements', async () => {
    const ingRepo = mockRepo();
    const moveRepo = mockRepo();
    ingRepo.find.mockResolvedValue([{ id: 'ing-1', name: 'Paneer', reorderLevel: 500 }]);
    const query = {
      select: jest.fn().mockReturnThis(), addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(), groupBy: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([{ id: 'ing-1', balance: '400' }]),
    };
    Object.assign(moveRepo, { createQueryBuilder: () => query });

    const svc = new InventoryService(
      mockRepo() as any,
      ingRepo as any,
      moveRepo as any,
      mockRepo() as any,
      mockRepo() as any,
      mockRepo() as any,
    );
    const list = await svc.listIngredientsWithBalance('t-1', 'o-1');
    expect(query.where).toHaveBeenCalledWith({ tenantId: 't-1', outletId: 'o-1' });
    expect(query.addSelect).toHaveBeenCalledWith('SUM(m.deltaQty)', 'balance');
    expect(list[0].balance).toBe(400);
    expect(list[0].lowStock).toBe(true);
  });

  it('enforces append-only wallet balance and rejects overdraft', async () => {
    const custRepo = mockRepo();
    const walletRepo = mockRepo();
    custRepo.findOne.mockResolvedValue({ id: 'c-1', tenantId: 't-1' });
    walletRepo.find.mockResolvedValue([{ deltaPaise: 5000 }]);

    const svc = new CrmService(custRepo as any, mockRepo() as any, walletRepo as any);
    await expect(svc.addWalletTx(actor, 'c-1', -6000, 'order')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('surfaces unmapped aggregator items and matches waitlist tables by party size', async () => {
    const waitRepo = mockRepo();
    const aggRepo = mockRepo();
    const tableRepo = mockRepo();
    const menuRepo = mockRepo();

    waitRepo.findOne.mockResolvedValue({ id: 'w-1', tenantId: 't-1', outletId: 'o-1', status:'waiting', partySize: 5 });
    tableRepo.find.mockResolvedValue([
      { id: 'tbl-2', capacity: 2, status: 'free' },
      { id: 'tbl-6', capacity: 6, status: 'free' },
    ]);
    menuRepo.find.mockResolvedValue([{ name: 'Paneer Tikka' }]);
    aggRepo.findOne.mockResolvedValue(null);

    const svc = new ChannelsService(
      waitRepo as any,
      mockRepo() as any,
      aggRepo as any,
      tableRepo as any,
      menuRepo as any,
    );

    Object.assign(waitRepo,{manager:{transaction:(run:Function)=>run({
      findOne:waitRepo.findOne,find:tableRepo.find,save:waitRepo.save,query:async()=>[]
    })}});
    const match = await svc.matchTableForWaitlist(actor, 'w-1');
    expect(match.matchedTable?.id).toBe('tbl-6');

    const agg = await svc.receiveAggregatorWebhook('t-1', 'o-1', 'swiggy', 'SW-99', [
      { name: 'Paneer Tikka', quantity: 1 },
      { name: 'Unknown Special', quantity: 1 },
    ]);
    expect(agg.unmappedItems).toEqual(['Unknown Special']);
  });

  it('blocks gated features on downgraded Free SaaS plan', async () => {
    const subRepo = mockRepo();
    subRepo.findOne.mockResolvedValue({
      tenantId: 't-1',
      planCode: 'free',
      entitlements: PLAN_ENTITLEMENTS.free,
    });

    const svc = new GrowthService(
      mockRepo() as any,
      mockRepo() as any,
      mockRepo() as any,
      subRepo as any,
      mockRepo() as any,
      mockRepo() as any,
    );

    await expect(svc.assertEntitlement('t-1', 'o-1', 'aggregators')).rejects.toThrow(
      ForbiddenException,
    );
    expect(await svc.assertEntitlement('t-1', 'o-1', 'pos')).toBe(true);
  });
});
