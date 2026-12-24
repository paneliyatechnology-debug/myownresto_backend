import { VerifiedPaymentConfirmationService } from './verified-payment-confirmation.service';

describe('verified online payment confirmation', () => {
  it('rejects missing or cross-tenant evidence before contacting a gateway', async () => {
    const db = { query: jest.fn().mockResolvedValue([]), transaction: jest.fn() };
    const accounts = { resolveEnabledClient: jest.fn() };
    const service = new VerifiedPaymentConfirmationService(db as any, accounts as any, {} as any, {} as any, {} as any);
    await expect(service.confirm('order-a', 'other-tenant')).rejects.toThrow('Verified payment evidence not found');
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining('o.tenant_id=$2'), ['order-a', 'other-tenant']);
    expect(accounts.resolveEnabledClient).not.toHaveBeenCalled();
  });
  it('rejects currency and amount mismatches without creating records', async () => {
    const db = { query: jest.fn().mockResolvedValue([{ payment_mode: 'test', currency: 'USD', amount_paise: 100, total_paise: 100, key_id: 'rzp_test_abc' }]), transaction: jest.fn() };
    const accounts = { resolveEnabledClient: jest.fn() };
    const service = new VerifiedPaymentConfirmationService(db as any, accounts as any, {} as any, {} as any, {} as any);
    await expect(service.confirm('order-a', 'tenant-a')).rejects.toThrow('does not match');
    expect(db.transaction).not.toHaveBeenCalled();
    db.query.mockResolvedValue([{ payment_mode: 'test', currency: 'INR', amount_paise: 100, total_paise: 101, key_id: 'rzp_test_abc' }]);
    await expect(service.confirm('order-a', 'tenant-a')).rejects.toThrow('does not match');
    expect(accounts.resolveEnabledClient).not.toHaveBeenCalled();
  });
  it('does not record an uncaptured gateway payment', async () => {
    const db = { query: jest.fn().mockResolvedValue([{ payment_mode: 'test', currency: 'INR', amount_paise: 100, total_paise: 100, key_id: 'rzp_test_abc', razorpay_order_id: 'order_1', razorpay_payment_id: 'pay_1' }]), transaction: jest.fn() };
    const accounts = { resolveEnabledClient: jest.fn().mockResolvedValue({ keyId: 'rzp_test_abc', mode: 'test', client: { assertCapturedPayment: jest.fn().mockRejectedValue(new Error('not captured')) } }) };
    const service = new VerifiedPaymentConfirmationService(db as any, accounts as any, {} as any, {} as any, {} as any);
    await expect(service.confirm('order-a', 'tenant-a')).rejects.toThrow('not captured');
    expect(db.transaction).not.toHaveBeenCalled();
  });
});
