import { OrderActivityEntity } from './entities/order-activity.entity';
import { OrderEntity } from './entities/order.entity';
import { orderSnapshot, registerView } from './order-response';

describe('order response views', () => {
  it('keeps the activity badge, limits the register trail and leaves audit records intact', () => {
    const activities = Array.from({ length: 37 }, (_, index) => Object.assign(new OrderActivityEntity(), {
      id: String(index), summary: 'Updated quantity', actorName: 'Cashier', previousValue: { quantity: index },
    }));
    const order = Object.assign(new OrderEntity(), { totalPaise: 0, version: 7, tenantId: 'tenant' });
    const inspector = orderSnapshot(order, null, [], [], activities);
    const pos = registerView(inspector);
    expect(pos.activityCount).toBe(37);
    expect(pos.activities).toEqual(inspector.activities.slice(0, 12));
    expect(pos.activities).toHaveLength(12);
    expect(pos.order).toMatchObject({ totalPaise: 0, version: 7 });
    expect(pos.order).not.toHaveProperty('tenantId');
    expect(inspector.activities).toHaveLength(37);
    expect(inspector.activities[0]).not.toHaveProperty('previousValue');
    expect(activities[0].previousValue).toEqual({ quantity: 0 });
  });
});
