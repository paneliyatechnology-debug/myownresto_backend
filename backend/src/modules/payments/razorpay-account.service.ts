import { BadRequestException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as crypto from 'crypto';
import { IsNull, Repository } from 'typeorm';
import { AuthenticatedUser } from '../auth/decorators/auth.decorators';
import { AuditLogService } from '../auth/services/audit-log.service';
import { RazorpayAccountEntity } from './entities/razorpay-account.entity';
import { RazorpayClient } from './razorpay.client';

function encryptionKey(): Buffer {
  const key = process.env.PAYMENT_CREDENTIALS_ENCRYPTION_KEY || '';
  if (!/^[a-fA-F0-9]{64}$/.test(key)) throw new ServiceUnavailableException('Payment credential encryption is not configured');
  return Buffer.from(key, 'hex');
}
export function encryptPaymentSecret(value: string, tenantId: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  cipher.setAAD(Buffer.from(tenantId));
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return `v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${ciphertext.toString('base64')}`;
}
export function decryptPaymentSecret(value: string, tenantId: string): string {
  const [version, iv, tag, ciphertext] = value.split(':');
  if (version !== 'v1' || !iv || !tag || !ciphertext) throw new ServiceUnavailableException('Invalid encrypted payment configuration');
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(iv, 'base64'));
    decipher.setAAD(Buffer.from(tenantId));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64')), decipher.final()]).toString('utf8');
  } catch { throw new ServiceUnavailableException('Unable to decrypt payment configuration'); }
}

@Injectable()
export class RazorpayAccountService {
  constructor(@InjectRepository(RazorpayAccountEntity) private readonly accounts: Repository<RazorpayAccountEntity>, private readonly audit: AuditLogService) {}
  private assertOwner(actor: AuthenticatedUser) {
    if (!actor.outletId || actor.roleName !== 'owner') throw new ForbiddenException('Only the restaurant owner can manage payment credentials');
  }
  async status(actor: AuthenticatedUser) {
    this.assertOwner(actor);
    const account = await this.accounts.findOne({ where: { tenantId: actor.tenantId, outletId: actor.outletId } });
    return { configured: Boolean(account), enabled: account?.enabled ?? false, keyId: account?.keyId ?? null, mode: account ? (account.keyId.startsWith('rzp_live_') ? 'live' : 'test') : null, lastVerifiedAt: account?.lastVerifiedAt ?? null, updatedAt: account?.updatedAt ?? null };
  }
  async connect(actor: AuthenticatedUser, input: { keyId: string; keySecret: string; webhookSecret: string }) {
    this.assertOwner(actor);
    if (!/^rzp_(test|live)_[A-Za-z0-9]+$/.test(input.keyId || '') || typeof input.keySecret !== 'string' || input.keySecret.length < 8 || typeof input.webhookSecret !== 'string' || input.webhookSecret.length < 8) throw new BadRequestException('Enter a valid key ID, key secret and webhook secret');
    await new RazorpayClient(input.keyId,input.keySecret).testConnection();
    const existing = await this.accounts.findOne({ where: { tenantId: actor.tenantId, outletId: actor.outletId } });
    const account = this.accounts.create({ ...existing, tenantId: actor.tenantId, outletId: actor.outletId, keyId: input.keyId, encryptedKeySecret: encryptPaymentSecret(input.keySecret, actor.tenantId), encryptedWebhookSecret: encryptPaymentSecret(input.webhookSecret, actor.tenantId), enabled: false, lastVerifiedAt: new Date() });
    await this.accounts.save(account);
    await this.audit.record({ tenantId: actor.tenantId, outletId: actor.outletId, userId: actor.userId, action: 'payment_config.updated', resource: 'razorpay_account' });
    return this.status(actor);
  }
  async secrets(tenantId: string, outletId:string, originalKey?:string) {
    let account = await this.accounts.createQueryBuilder('account').addSelect(['account.encryptedKeySecret', 'account.encryptedWebhookSecret']).where('account.tenantId = :tenantId AND account.outletId = :outletId', { tenantId,outletId }).getOne();
    if(originalKey && account?.keyId!==originalKey) {
      const [prior]=await this.accounts.query('SELECT key_id AS "keyId", encrypted_key_secret AS "encryptedKeySecret", encrypted_webhook_secret AS "encryptedWebhookSecret" FROM previous_payment_keys WHERE tenant_id=$1 AND outlet_id=$2 AND key_id=$3',[tenantId,outletId,originalKey]);
      account=prior;
    }
    if (!account) throw new NotFoundException('Razorpay is not configured');
    return { account, keySecret: decryptPaymentSecret(account.encryptedKeySecret, tenantId), webhookSecret: decryptPaymentSecret(account.encryptedWebhookSecret, tenantId) };
  }
  async resolveEnabledClient(tenantId: string,outletId:string) {
    const { account, keySecret } = await this.secrets(tenantId,outletId);
    if (!account.enabled || !account.lastVerifiedAt) throw new ServiceUnavailableException('Online payment is not enabled for this restaurant');
    if (!/^rzp_(test|live)_[A-Za-z0-9]+$/.test(account.keyId)) throw new ServiceUnavailableException('Invalid payment account configuration');
    return { client: new RazorpayClient(account.keyId, keySecret), keyId: account.keyId, mode: account.keyId.startsWith('rzp_live_') ? 'live' as const : 'test' as const };
  }
  async test(actor: AuthenticatedUser) {
    this.assertOwner(actor);
    const { account, keySecret } = await this.secrets(actor.tenantId,actor.outletId);
    await new RazorpayClient(account.keyId, keySecret).testConnection();
    const updated = await this.accounts.update({ tenantId: actor.tenantId, outletId: actor.outletId, keyId: account.keyId, encryptedKeySecret: account.encryptedKeySecret }, { lastVerifiedAt: new Date() });
    if (!updated.affected) throw new BadRequestException('Credentials changed during verification. Test the connection again');
    return this.status(actor);
  }
  async setEnabled(actor: AuthenticatedUser, enabled: boolean) {
    this.assertOwner(actor);
    const account = await this.accounts.findOne({ where: { tenantId: actor.tenantId, outletId: actor.outletId } });
    if (!account) throw new NotFoundException('Razorpay is not configured');
    if (enabled && !account.lastVerifiedAt) throw new BadRequestException('Test the connection before enabling online payments');
    const updated = await this.accounts.update({ tenantId: actor.tenantId, outletId: actor.outletId, keyId: account.keyId, lastVerifiedAt: account.lastVerifiedAt ?? IsNull() }, { enabled });
    if (!updated.affected) throw new BadRequestException('Payment configuration changed. Refresh and try again');
    await this.audit.record({ tenantId: actor.tenantId, outletId: actor.outletId, userId: actor.userId, action: enabled ? 'payment_config.enabled' : 'payment_config.disabled', resource: 'razorpay_account' });
    return this.status(actor);
  }
}

