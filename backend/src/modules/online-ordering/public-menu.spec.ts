import { OnlineOrderingController, OnlineOrderingService } from './online-ordering.module';

describe('public menu outlet resolution', () => {
  const outletId = '27aacc31-2be1-40f4-bd7e-199c96d6d08e';
  const outlet = { id: outletId, tenantId: 'tenant-1', isActive: true };
  const settings = { tenantId: 'tenant-1', outletId, outletSlug: 'main-01', displayName: 'Main', enabledPaymentMethods: [], onlineOrderingEnabled: true };
  const outletRepo = { findOne: jest.fn(), find: jest.fn() };
  const settingsRepo = { find: jest.fn() };
  const emptyRepo = { find: jest.fn().mockResolvedValue([]) };
  let service: OnlineOrderingService;

  beforeEach(() => {
    jest.clearAllMocks();
    outletRepo.findOne.mockResolvedValue(outlet);
    service = new OnlineOrderingService({query:jest.fn().mockResolvedValue([])} as any, {} as any, {} as any, settingsRepo as any, {} as any, {} as any, outletRepo as any, emptyRepo as any, emptyRepo as any, emptyRepo as any, emptyRepo as any);
    jest.spyOn(service, 'ensureSettings').mockResolvedValue(settings as any);
  });

  it('resolves a unique outlet ID without relying on a shared slug', async () => {
    const result = await service.getPublicMenu(outletId);
    expect(result.outlet.outletId).toBe(outletId);
    expect(result.outlet.bookingsEnabled).toBe(false);
    expect(result.outlet.couponsEnabled).toBe(false);
    expect(settingsRepo.find).not.toHaveBeenCalled();
    expect(outletRepo.findOne).toHaveBeenCalledWith({ where: { id: outletId, isActive: true } });
  });

  it('rejects an old shared slug instead of selecting another restaurant', async () => {
    settingsRepo.find.mockResolvedValue([{ ...settings }, { ...settings, tenantId: 'tenant-2', outletId: 'other' }]);
    await expect(service.getPublicMenu('main-01')).rejects.toThrow('ambiguous');
  });
});

describe('online payment order transitions', () => {
  it('cannot advance an unverified gateway order even with staff access', async () => {
    const orderRepo = { findOne: jest.fn().mockResolvedValue({ tenantId: 'tenant-a', paymentMethod: 'online_gateway', paymentStatus: 'pending', onlineStatus: 'awaiting_payment' }) };
    const dataSource = { transaction: jest.fn() };
    const service = new OnlineOrderingService(dataSource as any, {} as any, {} as any, {} as any, orderRepo as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    await expect(service.transitionStatus({ tenantId: 'tenant-a' } as any, 'order-id', 'pending')).rejects.toThrow('verified gateway confirmation');
    expect(orderRepo.findOne).toHaveBeenCalledWith({ where: { id: 'order-id', tenantId: 'tenant-a' } });
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });
});

describe('public dine-in order table ownership', () => {
  it('rejects a table that is not in the resolved outlet before creating an order', async () => {
    const orderRepo = { findOne: jest.fn().mockResolvedValue(null) };
    const settingsRepo = { findOneOrFail: jest.fn().mockResolvedValue({ tenantId: 'tenant-a', outletId: 'outlet-a' }) };
    const db = { transaction: jest.fn() };
    const service = new OnlineOrderingService(db as any, {} as any, {} as any, settingsRepo as any, orderRepo as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    jest.spyOn(service, 'getPublicMenu').mockResolvedValue({ outlet: { outletId: 'outlet-a' }, tables: [{ id: 'table-a', code: 'T1' }], items: [] } as any);
    await expect(service.placePublicOrder({ outletSlug: 'outlet-a', source: 'online_menu', orderType: 'dine_in', tableCode: 'T2', customerName: 'Guest', customerPhone: '123', paymentMethod: 'online_gateway', items: [{ itemId: 'item', quantity: 1 }] })).rejects.toThrow('valid table');
    expect(db.transaction).not.toHaveBeenCalled();
  });
});

describe('online settings tenant isolation', () => {
  it('does not overwrite tenant, outlet or record identity from submitted settings', async () => {
    const settings = { id: 'settings-a', tenantId: 'tenant-a', outletId: 'outlet-a', displayName: 'Old' };
    const repo = { save: jest.fn(async value => value) };
    const service = { ensureSettings: jest.fn().mockResolvedValue(settings), settingsRepo: repo };
    const controller = new OnlineOrderingController(service as any, {} as any);
    const result = await controller.updateSettings({ tenantId: 'tenant-a', outletId: 'outlet-a' } as any, { id: 'settings-b', tenantId: 'tenant-b', displayName: 'Updated' });
    expect(result).toEqual({ id: 'settings-a', tenantId: 'tenant-a', outletId: 'outlet-a', displayName: 'Updated' });
    expect(service.ensureSettings).toHaveBeenCalledWith('tenant-a', 'outlet-a');
  });
});

describe('verified test payment status', () => {
  it('limits queue rows and skips payment evidence reads for live orders', async () => {
    const orders = {find:jest.fn().mockResolvedValue([{id:'one',tenantId:'tenant',paymentMode:'live',
      itemsSnapshot:[{itemName:'Dosa',cost:123,addons:[{name:'Mint',id:3}]}]}])};
    const db = {query:jest.fn().mockResolvedValue([])};
    const service = new OnlineOrderingService(db as any, {} as any, {} as any, {} as any, orders as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    expect(await service.listOnlineOrders('tenant','outlet',true)).toEqual([{id:'one',paymentMode:'live',
      testPaymentVerified:false,itemsSnapshot:[{itemName:'Dosa',addons:[{name:'Mint'}]}]}]);
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(orders.find.mock.calls[0][0].select).not.toContain('customerEmail');
  });

  it('looks up evidence only within the authenticated tenant and returned orders', async () => {
    const id = '27aacc31-2be1-40f4-bd7e-199c96d6d08e';
    const orders = { find: jest.fn().mockResolvedValue([{ id, paymentMode: 'test' }]) };
    const db = { query: jest.fn().mockResolvedValue([{ online_order_id: id }]) };
    const service = new OnlineOrderingService(db as any, {} as any, {} as any, {} as any, orders as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    await expect(service.listOnlineOrders('tenant-a', 'outlet-a')).resolves.toEqual([{ id, paymentMode: 'test', testPaymentVerified: true }]);
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining('tenant_id = $1'), ['tenant-a', [id]]);
  });
});

describe('server tracking response', () => {
  it('returns the restaurant and safe item defaults only for the valid token', async () => {
    const order = { orderId: 'o-1', trackingToken: 'secret', tenantId: 't-1', outletId: 'out-1', orderNumber: 'ONL-1', paymentMode: 'test', itemsSnapshot: [{ itemName: 'Dosa', quantity: 1 }] };
    const online = { findOne: jest.fn().mockResolvedValue(order) };
    const settings = { findOne: jest.fn().mockResolvedValue({ displayName: 'Main', estimatedPrepMinutes: 20 }) };
    const service = new OnlineOrderingService({query:jest.fn().mockResolvedValue([])} as any, {} as any, {} as any, settings as any, online as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    await expect(service.trackPublicOrder('o-1', 'wrong')).rejects.toThrow('Invalid tracking');
    expect(settings.findOne).not.toHaveBeenCalled();
    const result = await service.trackPublicOrder('o-1', 'secret');
    expect(result).toMatchObject({ outletName: 'Main', estimatedPrepMinutes: 20, paymentMode: 'test', items: [{ itemName: 'Dosa', addons: [], notes: '' }] });
    expect(result).not.toHaveProperty('trackingToken');
  });
});
