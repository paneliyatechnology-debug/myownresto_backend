import {BadRequestException, ForbiddenException} from '@nestjs/common';
import {AuthenticatedUser} from '../auth/decorators/auth.decorators';

export type DirectUpi = { vpa: string; payee: string; enabled: boolean };

export function requireOwner(actor: AuthenticatedUser) {
  if (actor.roleName !== 'owner' || !actor.outletId) throw new ForbiddenException('Only the outlet owner can approve UPI payments');
}

export function validateDirect(input: DirectUpi): DirectUpi {
  const vpa = typeof input?.vpa === 'string' ? input.vpa.trim() : '';
  const payee = typeof input?.payee === 'string' ? input.payee.trim() : '';
  if (!/^[a-z0-9][a-z0-9._-]{1,63}@[a-z0-9][a-z0-9.-]{1,34}$/i.test(vpa) ||
      !payee || payee.length > 80 || /[\x00-\x1f]/.test(payee) || typeof input.enabled !== 'boolean')
    throw new BadRequestException('Enter the bank account name and a valid UPI ID.');
  return {vpa, payee, enabled:input.enabled};
}

export function paymentUri(config: DirectUpi, amount: number, ref: string) {
  const values = {pa:config.vpa,pn:config.payee,am:(amount/100).toFixed(2),cu:'INR',tn:'Bill '+ref,tr:ref};
  return 'upi://pay?' + Object.entries(values).map(([k,v])=>k+'='+encodeURIComponent(v)).join('&');
}
