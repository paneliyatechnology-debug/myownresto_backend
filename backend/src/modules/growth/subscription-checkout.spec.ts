import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { GrowthService, SubscriptionCheckoutService } from './growth.module';

describe('subscription checkout safeguards', () => {
  it('rejects direct activation of paid plans before touching the database', async () => {
    const repo = { findOne: jest.fn(), save: jest.fn() };
    const service = new GrowthService({} as any, {} as any, {} as any, repo as any, {} as any, {} as any);
    await expect(service.changePlan('tenant', 'outlet', 'enterprise')).rejects.toBeInstanceOf(ForbiddenException);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('does not create checkout attempts when test configuration is absent', async () => {
    const db = { query: jest.fn() };
    const service = new SubscriptionCheckoutService(db as any, {} as any);
    const old = process.env.SAAS_RAZORPAY_KEY_ID;
    delete process.env.SAAS_RAZORPAY_KEY_ID;
    try {
      await expect(service.create({ tenantId: 't', outletId: 'o' } as any, 'pro', 'monthly')).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(db.query).not.toHaveBeenCalled();
    } finally {
      if (old !== undefined) process.env.SAAS_RAZORPAY_KEY_ID = old;
    }
  });
});
