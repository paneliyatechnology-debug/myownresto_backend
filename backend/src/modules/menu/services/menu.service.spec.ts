import { DataSource } from 'typeorm';
import { PermissionKey, RoleName } from '../../auth/constants/permissions.constant';
import { AuditLogService } from '../../auth/services/audit-log.service';
import { MenuTranslationService } from './menu-translation.service';
import { MenuService } from './menu.service';

const mockRepo = () => ({
  findOne: jest.fn(),
  find: jest.fn().mockResolvedValue([]),
  create: jest.fn((v) => v),
  save: jest.fn(async (v) => v),
});

describe('MenuService (sync, availability, AI translation)', () => {
  let service: MenuService;
  let itemRepo: ReturnType<typeof mockRepo>;
  let auditLogService: { record: jest.Mock };

  beforeEach(() => {
    itemRepo = mockRepo();
    auditLogService = { record: jest.fn().mockResolvedValue({}) };
    service = new MenuService(
      {} as DataSource,
      auditLogService as unknown as AuditLogService,
      new MenuTranslationService(),
      mockRepo() as any,
      itemRepo as any,
      mockRepo() as any,
      mockRepo() as any,
      mockRepo() as any,
      mockRepo() as any,
    );
  });

  it('updates selected options in one outlet without clearing other groups', async () => {
    const actor = {userId:'u',tenantId:'t',outletId:'o',roleId:'r',roleName:RoleName.OWNER,permissions:[PermissionKey.EDIT_MENU]};
    const item = {id:'dish',tenantId:'t',outletId:'o'};
    itemRepo.findOne.mockResolvedValue(item);
    const manager = {findOne:jest.fn().mockResolvedValue(item),delete:jest.fn(),insert:jest.fn(),save:jest.fn().mockResolvedValue(item)};
    (service as any).dataSource.transaction = (run:Function) => run(manager);
    await service.updateItem(actor,'dish',{variants:[{name:'Large',pricePaise:2500}]});
    expect(manager.delete).toHaveBeenCalledTimes(1);
    expect(manager.delete).toHaveBeenCalledWith(expect.anything(),{itemId:'dish',tenantId:'t',outletId:'o'});
    expect(manager.insert.mock.calls[0][1][0]).toMatchObject({itemId:'dish',tenantId:'t',outletId:'o',pricePaise:2500});
    await service.updateItem(actor,'dish',{name:'Tea'});
    expect(manager.delete).toHaveBeenCalledTimes(1);
    manager.findOne.mockResolvedValue(null);
    await expect(service.updateItem(actor,'dish',{addons:[]})).rejects.toThrow('outlet');
    expect(manager.delete).toHaveBeenCalledTimes(1);
  });

  it('returns delta sync payload with server_wins conflict rule', async () => {
    itemRepo.find.mockResolvedValue([{ id: 'item-1', name: 'Paneer Tikka' }]);
    const res = await service.syncSince('tenant-1', 'outlet-1', '2026-11-01T00:00:00.000Z');
    expect(res.conflictRule).toBe('server_wins');
    expect(res.items).toHaveLength(1);
    expect(itemRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({ withDeleted: true }),
    );
  });

  it('translates menu items using fallback translator and records audit log', async () => {
    itemRepo.find.mockResolvedValue([
      {
        id: 'item-1',
        tenantId: 'tenant-1',
        name: 'Paneer Tikka',
        description: 'Grilled cheese',
        translations: {},
      },
    ]);

    const res = await service.translateMenu(
      {
        userId: 'user-1',
        tenantId: 'tenant-1',
        outletId: 'outlet-1',
        roleId: 'role-owner',
        roleName: RoleName.OWNER,
        permissions: [PermissionKey.EDIT_MENU],
      },
      { targetLanguage: 'Hindi' },
    );

    expect(res.updatedCount).toBe(1);
    expect(res.results[0].name).toBe('[Hindi] Paneer Tikka');
    expect(itemRepo.save).toHaveBeenCalled();
    expect(auditLogService.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'menu.ai_translated' }),
    );
  });
});
