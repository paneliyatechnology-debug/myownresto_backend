import { paymentUri, requireOwner, validateDirect } from './direct-upi';
import { AuthenticatedUser } from '../auth/decorators/auth.decorators';

const config = {vpa:'cafe@bank', payee:'Café & Grill', enabled:true};

it('encodes one exact amount and the configured payee', () => {
  const uri = new URL(paymentUri(config,60901,'abc'));
  expect(uri.protocol).toBe('upi:');
  expect(uri.searchParams.getAll('am')).toEqual(['609.01']);
  expect(uri.searchParams.get('pn')).toBe(config.payee);
  expect(uri.searchParams.get('pa')).toBe(config.vpa);
  expect(uri.searchParams.get('tr')).toBe('abc');
});
it('rejects malformed UPI settings',()=>{
  expect(()=>validateDirect({...config,vpa:'x@y&am=1'})).toThrow();
  expect(()=>validateDirect({...config,payee:'  '})).toThrow();
});
it('restricts approval to outlet owners',()=>{
  for(const roleName of ['cashier','waiter','manager']) {
    expect(()=>requireOwner({roleName,outletId:'a'} as AuthenticatedUser)).toThrow();
  }
});
