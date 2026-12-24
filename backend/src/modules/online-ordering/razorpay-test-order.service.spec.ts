import { RazorpayTestOrderService } from './razorpay-test-order.service';

describe('restaurant Razorpay test order creation', () => {
  const orderId = '27aacc31-2be1-40f4-bd7e-199c96d6d08e';
  const order = { id: '37aacc31-2be1-40f4-bd7e-199c96d6d08e', tenant_id: 'hotel-a', outlet_id:'branch', total_paise: 5000, payment_method: 'online_gateway', payment_status: 'pending', online_status: 'awaiting_payment' };
  it('does not resolve credentials for an invalid tracking token', async () => {
    const db = { query: jest.fn().mockResolvedValue([]) };
    const accounts = { resolveEnabledClient: jest.fn() };
    const service = new RazorpayTestOrderService(db as any, accounts as any, {} as any);
    await expect(service.create(orderId, 'wrong')).rejects.toThrow('Order not found');
    expect(accounts.resolveEnabledClient).not.toHaveBeenCalled();
  });
  it('rejects live mode before creating a gateway order', async () => {
    const db = { query: jest.fn().mockResolvedValue([order]), transaction: jest.fn() };
    const client = { createOrder: jest.fn() };
    const accounts = { resolveEnabledClient: jest.fn().mockResolvedValue({ client, keyId: 'rzp_live_id', mode: 'live' }) };
    const service = new RazorpayTestOrderService(db as any, accounts as any, {} as any);
    await expect(service.create(orderId, 'token')).rejects.toThrow('Live checkout is not available');
    expect(accounts.resolveEnabledClient).toHaveBeenCalledWith('hotel-a','branch');
    expect(client.createOrder).not.toHaveBeenCalled();
  });
  it('reuses the stored order rather than creating a duplicate', async () => {
    const manager = { query: jest.fn().mockResolvedValueOnce([order]).mockResolvedValueOnce([{ key_id: 'rzp_test_id', amount_paise: 5000, razorpay_order_id: 'order_existing', state: 'created' }]) };
    const db = { query: jest.fn().mockResolvedValue([order]), transaction: jest.fn(async (fn) => fn(manager)) };
    const client = { createOrder: jest.fn() };
    const accounts = { resolveEnabledClient: jest.fn().mockResolvedValue({ client, keyId: 'rzp_test_id', mode: 'test' }) };
    const service = new RazorpayTestOrderService(db as any, accounts as any, {} as any);
    await expect(service.create(orderId, 'token')).resolves.toMatchObject({ razorpayOrderId: 'order_existing', amount: 5000 });
    expect(client.createOrder).not.toHaveBeenCalled();
  });
  it('does not call the gateway when a tracking token belongs to another order', async () => {
    const db = { query: jest.fn().mockResolvedValue([]) };
    const accounts = { resolveEnabledClient: jest.fn() };
    const service = new RazorpayTestOrderService(db as any, accounts as any, {} as any);
    await expect(service.verify(orderId, 'wrong-token', 'pay_123', 'signature')).rejects.toThrow('Order not found');
    expect(accounts.resolveEnabledClient).not.toHaveBeenCalled();
  });
  it('never records evidence after an invalid signature', async () => {
    const saved = { ...order, key_id: 'rzp_test_id', amount_paise: 5000, razorpay_order_id: 'order_123', state: 'created' };
    const db = { query: jest.fn().mockResolvedValue([saved]), transaction: jest.fn() };
    const client = { verifyCheckoutSignature: jest.fn(() => { throw new Error('Invalid payment signature'); }), assertCapturedPayment: jest.fn() };
    const accounts = { resolveEnabledClient: jest.fn().mockResolvedValue({ client, keyId: 'rzp_test_id', mode: 'test' }) };
    const service = new RazorpayTestOrderService(db as any, accounts as any, {} as any);
    await expect(service.verify(orderId, 'token', 'pay_123', 'bad')).rejects.toThrow('Invalid payment signature');
    expect(client.assertCapturedPayment).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
  });
  it('never records an authorized but uncaptured payment', async () => {
    const saved = { ...order, key_id: 'rzp_test_id', amount_paise: 5000, razorpay_order_id: 'order_123', state: 'created' };
    const db = { query: jest.fn().mockResolvedValue([saved]), transaction: jest.fn() };
    const client = { verifyCheckoutSignature: jest.fn(), assertCapturedPayment: jest.fn().mockRejectedValue(new Error('Payment is not captured')) };
    const accounts = { resolveEnabledClient: jest.fn().mockResolvedValue({ client, keyId: 'rzp_test_id', mode: 'test' }) };
    const service = new RazorpayTestOrderService(db as any, accounts as any, {} as any);
    await expect(service.verify(orderId, 'token', 'pay_123', 'signature')).rejects.toThrow('not captured');
    expect(db.transaction).not.toHaveBeenCalled();
  });
  it('applies verified evidence only when isolated test confirmation is explicitly enabled', async () => {
    const original = process.env.RAZORPAY_TEST_CONFIRMATION_ENABLED;
    process.env.RAZORPAY_TEST_CONFIRMATION_ENABLED = 'true';
    try {
      const saved = { ...order, key_id: 'rzp_test_id', amount_paise: 5000, razorpay_order_id: 'order_123', state: 'created' };
      const manager = { query: jest.fn().mockResolvedValueOnce([{ id: order.id }]).mockResolvedValueOnce([]).mockResolvedValueOnce([]) };
      const db = { query: jest.fn().mockResolvedValue([saved]), transaction: jest.fn(async fn => fn(manager)) };
      const client = { verifyCheckoutSignature: jest.fn(), assertCapturedPayment: jest.fn().mockResolvedValue({ status: 'captured' }) };
      const accounts = { resolveEnabledClient: jest.fn().mockResolvedValue({ client, keyId: 'rzp_test_id', mode: 'test' }) };
      const confirmation = { confirm: jest.fn().mockResolvedValue({ deduplicated: false }) };
      const service = new RazorpayTestOrderService(db as any, accounts as any, confirmation as any);
      await expect(service.verify(orderId, 'token', 'pay_123', 'signature')).resolves.toMatchObject({ verified: true, appliedToOrder: true });
      expect(confirmation.confirm).toHaveBeenCalledWith(order.id, 'hotel-a');
    } finally {
      if (original === undefined) delete process.env.RAZORPAY_TEST_CONFIRMATION_ENABLED;
      else process.env.RAZORPAY_TEST_CONFIRMATION_ENABLED = original;
    }
  });
  it('does not invoke isolated confirmation for evidence-only checkout', async () => {
    const previous = process.env.RAZORPAY_TEST_CONFIRMATION_ENABLED;
    process.env.RAZORPAY_TEST_CONFIRMATION_ENABLED = 'true';
    try {
      const saved = { ...order, key_id: 'rzp_test_id', amount_paise: 5000, razorpay_order_id: 'order_123', state: 'created' };
      const manager = { query: jest.fn().mockResolvedValueOnce([{ id: order.id }]).mockResolvedValueOnce([]).mockResolvedValueOnce([]) };
      const db = { query: jest.fn().mockResolvedValue([saved]), transaction: jest.fn(async fn => fn(manager)) };
      const client = { verifyCheckoutSignature: jest.fn(), assertCapturedPayment: jest.fn().mockResolvedValue({ status: 'captured' }) };
      const accounts = { resolveEnabledClient: jest.fn().mockResolvedValue({ client, keyId: 'rzp_test_id', mode: 'test' }) };
      const confirmation = { confirm: jest.fn() };
      const service = new RazorpayTestOrderService(db as any, accounts as any, confirmation as any);
      await expect(service.verify(orderId, 'token', 'pay_123', 'signature', true)).resolves.toMatchObject({ verified: true, appliedToOrder: false });
      expect(confirmation.confirm).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.RAZORPAY_TEST_CONFIRMATION_ENABLED;
      else process.env.RAZORPAY_TEST_CONFIRMATION_ENABLED = previous;
    }
  });
});
