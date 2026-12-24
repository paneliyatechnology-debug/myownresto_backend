import { RazorpayAccountService, decryptPaymentSecret, encryptPaymentSecret } from './razorpay-account.service';

describe('restaurant Razorpay credentials', () => {
  const originalKey = process.env.PAYMENT_CREDENTIALS_ENCRYPTION_KEY;
  beforeEach(() => { process.env.PAYMENT_CREDENTIALS_ENCRYPTION_KEY = 'ab'.repeat(32); });
  afterAll(() => { if (originalKey === undefined) delete process.env.PAYMENT_CREDENTIALS_ENCRYPTION_KEY; else process.env.PAYMENT_CREDENTIALS_ENCRYPTION_KEY = originalKey; });

  it('encrypts secrets with tenant-bound authenticated encryption', () => {
    const encrypted = encryptPaymentSecret('test-secret-value', 'tenant-a');
    expect(encrypted).not.toContain('test-secret-value');
    expect(decryptPaymentSecret(encrypted, 'tenant-a')).toBe('test-secret-value');
    expect(() => decryptPaymentSecret(encrypted, 'tenant-b')).toThrow();
  });
  it('rejects non-owner access before querying credentials', async () => {
    const repository = { findOne: jest.fn() };
    const service = new RazorpayAccountService(repository as any, {} as any);
    await expect(service.status({ tenantId: 'tenant-a', outletId:'branch', roleName: 'cashier' } as any)).rejects.toThrow('Only the restaurant owner');
    expect(repository.findOne).not.toHaveBeenCalled();
  });
  it('returns only non-secret configuration fields for the authenticated tenant', async () => {
    const repository = { findOne: jest.fn().mockResolvedValue({ keyId: 'rzp_test_abc', enabled: false, encryptedKeySecret: 'hidden', encryptedWebhookSecret: 'hidden' }) };
    const service = new RazorpayAccountService(repository as any, {} as any);
    const result = await service.status({ tenantId: 'tenant-a', outletId:'branch', roleName: 'owner' } as any);
    expect(repository.findOne).toHaveBeenCalledWith({ where: { tenantId: 'tenant-a', outletId:'branch' } });
    expect(result).toEqual({ configured: true, enabled: false, keyId: 'rzp_test_abc', mode: 'test', lastVerifiedAt: null, updatedAt: null });
  });
  it('does not enable an untested restaurant account', async () => {
    const repository = { findOne: jest.fn().mockResolvedValue({ tenantId: 'tenant-a', lastVerifiedAt: null }), update: jest.fn() };
    const service = new RazorpayAccountService(repository as any, {} as any);
    await expect(service.setEnabled({ tenantId: 'tenant-a', outletId:'branch', roleName: 'owner' } as any, true)).rejects.toThrow('Test the connection');
    expect(repository.update).not.toHaveBeenCalled();
  });
});

it('does not fall back to the business account for a new branch',async()=>{
  const repo={findOne:jest.fn().mockResolvedValue(null)};
  const service=new RazorpayAccountService(repo as any,{} as any);
  const result=await service.status({tenantId:'t',outletId:'new',roleName:'owner'} as any);
  expect(repo.findOne).toHaveBeenCalledWith({where:{tenantId:'t',outletId:'new'}});
  expect(result).toMatchObject({configured:false,enabled:false,keyId:null});
});
