import { KotService } from './kot.service';
import { AuthenticatedUser } from '../auth/decorators/auth.decorators';

describe('Waiter notification access', () => {
  const actor: AuthenticatedUser = {
    tenantId: 'hotel', outletId: 'outlet', userId: 'waiter-1', roleName: 'waiter',
    roleId: 'role', features: ['pos'], permissions: ['create_order'],
  };
  const query = jest.fn();
  const save = jest.fn();
  const emitKotEvent = jest.fn();
  const ticketChanged = jest.fn();
  const findOne = jest.fn();
  const manager = { query, findOne, save };
  const service = new KotService(
    { manager: { ...manager, transaction: (fn: Function) => fn(manager) } } as any,
    {} as any, { emitKotEvent } as any, undefined, { ticketChanged } as any,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    query.mockResolvedValue([{ id: 'ticket', items: [{ quantity: 1 }] }]);
    findOne.mockResolvedValue({ id: 'ticket', status: 'ready' });
    save.mockImplementation((_, ticket) => ticket);
  });

  it('requires waiter role, POS feature and order permission', async () => {
    for (const override of [{ roleName: 'cashier' }, { features: [] }, { permissions: [] }]) {
      await expect(service.waiterTicket({ ...actor, ...override }, 'ticket')).rejects.toThrow('unavailable');
    }
    expect(query).not.toHaveBeenCalled();
  });

  it('rechecks the ticket sender under lock before changing status', async () => {
    query.mockResolvedValue([]);
    await expect(service.updateStatus(actor, 'ticket', 'served', true)).rejects.toThrow('unavailable');
    expect(query).toHaveBeenCalledWith(expect.stringContaining('actor_user_id'), ['hotel','outlet','ticket','waiter-1']);
    expect(save).not.toHaveBeenCalled();
  });

  it('rejects recalled tickets, tolerates repeated taps and avoids notifying the waiter about their own action', async () => {
    findOne.mockResolvedValueOnce({ id:'ticket', status:'preparing' });
    await expect(service.updateStatus(actor, 'ticket', 'served', true)).rejects.toThrow('ready');
    await service.updateStatus(actor, 'ticket', 'served', true);
    await service.updateStatus(actor, 'ticket', 'served', true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(emitKotEvent).toHaveBeenCalledTimes(1);
    expect(ticketChanged).not.toHaveBeenCalled();
  });
});
