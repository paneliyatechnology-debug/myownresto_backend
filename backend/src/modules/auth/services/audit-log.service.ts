import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuditLogEntity } from '../entities/audit-log.entity';

export interface AuditLogInput {
  tenantId: string;
  outletId?: string | null;
  userId?: string | null;
  deviceId?: string | null;
  action: string;
  resource: string;
  resourceId?: string | null;
  metadata?: Record<string, unknown> | null;
}

@Injectable()
export class AuditLogService {
  constructor(
    @InjectRepository(AuditLogEntity)
    private readonly auditRepo: Repository<AuditLogEntity>,
  ) {}

  async record(input: AuditLogInput): Promise<AuditLogEntity> {
    const entry = this.auditRepo.create({
      tenantId: input.tenantId,
      outletId: input.outletId ?? null,
      userId: input.userId ?? null,
      deviceId: input.deviceId ?? null,
      action: input.action,
      resource: input.resource,
      resourceId: input.resourceId ?? null,
      metadata: input.metadata ?? null,
    });
    return this.auditRepo.save(entry);
  }

  async listForTenant(tenantId: string, limit = 50): Promise<AuditLogEntity[]> {
    return this.auditRepo.find({
      where: { tenantId },
      order: { createdAt: 'DESC' },
      take: Math.min(Math.max(limit, 1), 200),
    });
  }

  /**
   * Counts consecutive failed PIN attempts for a user within `windowMs`
   * since the most recent successful PIN login (persisted in PostgreSQL audit_logs).
   */
  async countRecentFailedPinAttempts(
    tenantId: string,
    userId: string,
    windowMs = 5 * 60 * 1000,
  ): Promise<number> {
    const rows = await this.auditRepo.find({
      where: { tenantId, resource: 'user', resourceId: userId },
      order: { createdAt: 'DESC' },
      take: 10,
    });
    const cutoff = Date.now() - windowMs;
    let count = 0;
    for (const row of rows) {
      const ts = row.createdAt ? new Date(row.createdAt).getTime() : 0;
      if (ts < cutoff) break;
      if (row.action === 'auth.pin_login') break;
      if (row.action === 'auth.pin_login_failed') count += 1;
    }
    return count;
  }
}
