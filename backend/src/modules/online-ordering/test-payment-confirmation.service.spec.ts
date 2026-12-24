import { TestPaymentConfirmationService } from './test-payment-confirmation.service';

describe('isolated test payment confirmation', () => {
  const original = process.env.RAZORPAY_TEST_CONFIRMATION_ENABLED;
  afterEach(() => { if (original === undefined) delete process.env.RAZORPAY_TEST_CONFIRMATION_ENABLED; else process.env.RAZORPAY_TEST_CONFIRMATION_ENABLED = original; });
  it('does not touch sales data unless test confirmation is explicitly enabled', async () => {
    delete process.env.RAZORPAY_TEST_CONFIRMATION_ENABLED;
    const db = { transaction: jest.fn() };
    const service = new TestPaymentConfirmationService(db as any);
    await expect(service.confirm('order', 'tenant')).rejects.toThrow('isolated test environment');
    expect(db.transaction).not.toHaveBeenCalled();
  });
  it('rejects an order without matching verified evidence before writing payment or kitchen records', async () => {
    process.env.RAZORPAY_TEST_CONFIRMATION_ENABLED = 'true';
    const manager = { findOne: jest.fn().mockResolvedValue({ id: 'order', tenantId: 'tenant', totalPaise: 100, paymentMethod: 'online_gateway' }), query: jest.fn().mockResolvedValue([]), save: jest.fn() };
    const db = { transaction: jest.fn(async fn => fn(manager)) };
    const service = new TestPaymentConfirmationService(db as any);
    await expect(service.confirm('order', 'tenant')).rejects.toThrow('verified payment evidence');
    expect(manager.save).not.toHaveBeenCalled();
  });
});
