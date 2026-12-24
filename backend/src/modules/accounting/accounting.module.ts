import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Optional,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import {
  Column,
  CreateDateColumn,
  DataSource,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Repository,
  UpdateDateColumn,
} from 'typeorm';
import { assertPaise } from '../../common/money.util';
import { AuthModule } from '../auth/auth.module';
import { AuthenticatedUser, CurrentUser, RequirePermissions } from '../auth/decorators/auth.decorators';
import { PermissionKey } from '../auth/constants/permissions.constant';

@Entity('acc_accounts')
@Index(['tenantId', 'code'], { unique: true })
export class AccAccountEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Column({ type: 'varchar', length: 20 }) code!: string;
  @Column({ type: 'varchar', length: 120 }) name!: string;
  @Column({ type: 'varchar', length: 24 }) category!: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
  @Column({ name: 'is_active', type: 'boolean', default: true }) isActive!: boolean;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('acc_financial_periods')
export class AccFinancialPeriodEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Column({ type: 'varchar', length: 64 }) name!: string;
  @Column({ name: 'fiscal_year', type: 'varchar', length: 16 }) fiscalYear!: string;
  @Column({ name: 'start_date', type: 'varchar', length: 10 }) startDate!: string;
  @Column({ name: 'end_date', type: 'varchar', length: 10 }) endDate!: string;
  @Column({ type: 'varchar', length: 16, default: 'open' }) status!: 'open' | 'locked';
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('acc_journal_entries')
@Index(['tenantId', 'idempotencyKey'], { unique: true })
export class AccJournalEntryEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ name: 'entry_number', type: 'varchar', length: 40 }) entryNumber!: string;
  @Column({ name: 'idempotency_key', type: 'varchar', length: 120 }) idempotencyKey!: string;
  @Column({ name: 'posting_date', type: 'varchar', length: 10 }) postingDate!: string;
  @Column({ name: 'period_id', type: 'uuid', nullable: true }) periodId!: string | null;
  @Column({ name: 'source_type', type: 'varchar', length: 32 }) sourceType!: string;
  @Column({ name: 'source_id', type: 'varchar', length: 80, nullable: true }) sourceId!: string | null;
  @Column({ type: 'varchar', length: 240 }) description!: string;
  @Column({ type: 'varchar', length: 16, default: 'posted' }) status!: 'posted' | 'reversed';
  @Column({ name: 'total_debit_paise', type: 'int' }) totalDebitPaise!: number;
  @Column({ name: 'total_credit_paise', type: 'int' }) totalCreditPaise!: number;
  @Column({ name: 'created_by', type: 'varchar', length: 80, nullable: true }) createdBy!: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('acc_journal_lines')
export class AccJournalLineEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ name: 'journal_id', type: 'uuid' }) journalId!: string;
  @Column({ name: 'account_id', type: 'uuid' }) accountId!: string;
  @Column({ name: 'debit_paise', type: 'int', default: 0 }) debitPaise!: number;
  @Column({ name: 'credit_paise', type: 'int', default: 0 }) creditPaise!: number;
  @Column({ type: 'varchar', length: 180, nullable: true }) memo!: string | null;
}

@Entity('acc_cash_drawer_sessions')
export class AccCashDrawerSessionEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ name: 'opened_by', type: 'varchar', length: 80 }) openedBy!: string;
  @CreateDateColumn({ name: 'opened_at', type: 'timestamptz' }) openedAt!: Date;
  @Column({ name: 'opening_cash_paise', type: 'int', default: 0 }) openingCashPaise!: number;
  @Column({ name: 'expected_cash_paise', type: 'int', default: 0 }) expectedCashPaise!: number;
  @Column({ name: 'actual_cash_paise', type: 'int', nullable: true }) actualCashPaise!: number | null;
  @Column({ name: 'variance_paise', type: 'int', nullable: true }) variancePaise!: number | null;
  @Column({ name: 'variance_reason', type: 'varchar', length: 200, nullable: true }) varianceReason!: string | null;
  @Column({ type: 'varchar', length: 16, default: 'open' }) status!: 'open' | 'closed';
  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true }) closedAt!: Date | null;
  @Column({ name: 'closed_by', type: 'varchar', length: 80, nullable: true }) closedBy!: string | null;
}

@Entity('acc_receivables')
@Index(['tenantId', 'idempotencyKey'], { unique: true })
@Index(['tenantId', 'customerId'])
export class AccReceivableEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ name: 'order_id', type: 'uuid', nullable: true }) orderId!: string | null;
  @Column({ name: 'customer_id', type: 'varchar', length: 80 }) customerId!: string;
  @Column({ name: 'customer_name', type: 'varchar', length: 120 }) customerName!: string;
  @Column({ name: 'invoice_number', type: 'varchar', length: 64 }) invoiceNumber!: string;
  @Column({ name: 'total_paise', type: 'int', default: 0 }) totalPaise!: number;
  @Column({ name: 'paid_paise', type: 'int', default: 0 }) paidPaise!: number;
  @Column({ name: 'due_date', type: 'varchar', length: 20 }) dueDate!: string;
  @Column({ type: 'varchar', length: 16, default: 'open' }) status!: 'open' | 'partial' | 'paid' | 'void';
  @Column({ type: 'text', nullable: true }) notes!: string | null;
  @Column({ name: 'idempotency_key', type: 'varchar', length: 120 }) idempotencyKey!: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

@Entity('acc_receivable_transactions')
@Index(['tenantId', 'idempotencyKey'], { unique: true })
export class AccReceivableTxEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ name: 'receivable_id', type: 'uuid' }) receivableId!: string;
  @Column({ type: 'varchar', length: 24 }) type!: 'collection' | 'refund_adjustment' | 'void_reversal';
  @Column({ type: 'varchar', length: 24, default: 'cash' }) method!: string;
  @Column({ name: 'amount_paise', type: 'int' }) amountPaise!: number;
  @Column({ type: 'varchar', length: 120, nullable: true }) reference!: string | null;
  @Column({ name: 'journal_id', type: 'uuid', nullable: true }) journalId!: string | null;
  @Column({ name: 'idempotency_key', type: 'varchar', length: 120 }) idempotencyKey!: string;
  @Column({ name: 'created_by', type: 'uuid', nullable: true }) createdBy!: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

const DEFAULT_COA: Array<{ code: string; name: string; category: AccAccountEntity['category'] }> = [
  { code: '1001', name: 'Cash in Hand', category: 'asset' },
  { code: '1002', name: 'Cash Drawer', category: 'asset' },
  { code: '1010', name: 'Bank Account', category: 'asset' },
  { code: '1020', name: 'UPI Clearing', category: 'asset' },
  { code: '1021', name: 'Card Clearing', category: 'asset' },
  { code: '1100', name: 'Accounts Receivable', category: 'asset' },
  { code: '1200', name: 'Inventory Asset', category: 'asset' },
  { code: '1300', name: 'Input GST Credit', category: 'asset' },
  { code: '2001', name: 'Accounts Payable', category: 'liability' },
  { code: '2100', name: 'Customer Wallet Liability', category: 'liability' },
  { code: '2201', name: 'Output CGST', category: 'liability' },
  { code: '2202', name: 'Output SGST', category: 'liability' },
  { code: '2203', name: 'Output IGST', category: 'liability' },
  { code: '3001', name: 'Owner Capital', category: 'equity' },
  { code: '3002', name: 'Retained Earnings', category: 'equity' },
  { code: '4001', name: 'Food & Beverage Sales', category: 'revenue' },
  { code: '4003', name: 'Delivery Revenue', category: 'revenue' },
  { code: '4004', name: 'Service Charge Revenue', category: 'revenue' },
  { code: '4090', name: 'Sales Discounts (Contra)', category: 'revenue' },
  { code: '5001', name: 'Cost of Goods Sold', category: 'expense' },
  { code: '5100', name: 'Operating Expenses', category: 'expense' },
  { code: '5101', name: 'Utilities & Gas', category: 'expense' },
  { code: '5102', name: 'Packaging Expense', category: 'expense' },
  { code: '5103', name: 'Payment Gateway Charges', category: 'expense' },
  { code: '5999', name: 'Miscellaneous Expenses', category: 'expense' },
];

@Injectable()
export class AccountingService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(AccAccountEntity) private readonly accRepo: Repository<AccAccountEntity>,
    @InjectRepository(AccFinancialPeriodEntity) private readonly periodRepo: Repository<AccFinancialPeriodEntity>,
    @InjectRepository(AccJournalEntryEntity) private readonly journalRepo: Repository<AccJournalEntryEntity>,
    @InjectRepository(AccJournalLineEntity) private readonly lineRepo: Repository<AccJournalLineEntity>,
    @InjectRepository(AccCashDrawerSessionEntity) private readonly cashRepo: Repository<AccCashDrawerSessionEntity>,
    @Optional() @InjectRepository(AccReceivableEntity) private readonly receivableRepo?: Repository<AccReceivableEntity>,
    @Optional() @InjectRepository(AccReceivableTxEntity) private readonly receivableTxRepo?: Repository<AccReceivableTxEntity>,
  ) {}

  async ensureDefaults(tenantId: string) {
    const [existing, periods] = await Promise.all([
      this.accRepo.find({ where: { tenantId }, order: { code: 'ASC' } }),
      this.periodRepo.find({ where: { tenantId }, select: ['id'], take: 1 }),
    ]);
    const codes = new Set(existing.map(a => a.code));
    const missing = DEFAULT_COA.filter(a => !codes.has(a.code));
    if (!missing.length && periods.length) return existing;
    // Multiple registers can hydrate a new business at the same time.
    return this.accRepo.manager.transaction(async manager => {
      if (missing.length) {
        await manager.createQueryBuilder().insert().into(AccAccountEntity)
          .values(missing.map(a => ({tenantId, ...a}))).orIgnore().execute();
      }
      if (!periods.length) {
        await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['period:' + tenantId]);
        if (!await manager.existsBy(AccFinancialPeriodEntity, {tenantId})) {
          const year = new Date().getFullYear();
          await manager.insert(AccFinancialPeriodEntity, {
            tenantId, name: `FY ${year}-${year + 1}`, fiscalYear: `${year}-${year + 1}`,
            startDate: `${year}-04-01`, endDate: `${year + 1}-03-31`, status: 'open',
          });
        }
      }
      return missing.length ? manager.find(AccAccountEntity, {where: {tenantId}, order: {code: 'ASC'}}) : existing;
    });
  }

  async postJournal(
    actor: AuthenticatedUser,
    body: {
      outletId?: string;
      idempotencyKey: string;
      postingDate?: string;
      sourceType: string;
      sourceId?: string;
      description: string;
      lines: Array<{ accountCode?: string; accountId?: string; debitPaise: number; creditPaise: number; memo?: string }>;
    },
  ) {
    const accounts = await this.ensureDefaults(actor.tenantId);
    const existing = await this.journalRepo.findOne({
      where: { tenantId: actor.tenantId, idempotencyKey: body.idempotencyKey },
    });
    if (existing) {
      const lines = await this.lineRepo.find({ where: { journalId: existing.id } });
      return { journal: existing, lines };
    }

    if (!body.lines || body.lines.length < 2) {
      throw new BadRequestException('Journal requires at least 2 lines');
    }

    let totalDr = 0;
    let totalCr = 0;
    for (const l of body.lines) {
      assertPaise(l.debitPaise, 'debitPaise');
      assertPaise(l.creditPaise, 'creditPaise');
      totalDr += l.debitPaise;
      totalCr += l.creditPaise;
    }
    if (totalDr <= 0 || totalDr !== totalCr) {
      throw new BadRequestException(`Unbalanced journal: debit (${totalDr}) != credit (${totalCr})`);
    }

    const postingDate = body.postingDate || new Date().toISOString().slice(0, 10);
    const locked = await this.periodRepo.findOne({
      where: { tenantId: actor.tenantId, status: 'locked' },
    });
    if (locked && postingDate >= locked.startDate && postingDate <= locked.endDate) {
      throw new BadRequestException('Cannot post into a locked financial period');
    }

    const byId = new Map(accounts.map((a) => [a.id, a]));
    const byCode = new Map(accounts.map((a) => [a.code, a]));

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const resolvedOutletId = body.outletId && uuidRegex.test(body.outletId) ? body.outletId : actor.outletId;

    return this.dataSource.transaction(async (manager) => {
      const count = await manager.count(AccJournalEntryEntity, { where: { tenantId: actor.tenantId } });
      const entryNumber = `JV-${String(count + 1).padStart(5, '0')}`;
      const journal = await manager.save(
        AccJournalEntryEntity,
        manager.create(AccJournalEntryEntity, {
          tenantId: actor.tenantId,
          outletId: resolvedOutletId,
          entryNumber,
          idempotencyKey: body.idempotencyKey,
          postingDate,
          sourceType: body.sourceType,
          sourceId: body.sourceId ?? null,
          description: body.description,
          status: 'posted',
          totalDebitPaise: totalDr,
          totalCreditPaise: totalCr,
          createdBy: actor.userId,
        }),
      );

      const lineEntities = body.lines.map((l) => {
        const derivedCode =
          l.accountCode || (l.accountId?.startsWith('acc-') ? l.accountId.slice(4) : undefined);
        const acc =
          (l.accountId && byId.get(l.accountId)) ||
          (derivedCode && byCode.get(derivedCode));
        if (!acc) {
          throw new BadRequestException(`Account not found: ${l.accountId || l.accountCode}`);
        }
        return manager.create(AccJournalLineEntity, {
          journalId: journal.id,
          accountId: acc.id,
          debitPaise: l.debitPaise,
          creditPaise: l.creditPaise,
          memo: l.memo ?? null,
        });
      });

      const savedLines = await manager.save(AccJournalLineEntity, lineEntities);
      return { journal, lines: savedLines };
    });
  }

  async reverseJournal(actor: AuthenticatedUser, journalId: string, reason: string) {
    const orig = await this.journalRepo.findOne({ where: { id: journalId, tenantId: actor.tenantId } });
    if (!orig) throw new NotFoundException('Journal not found');
    if (orig.status === 'reversed') {
      throw new BadRequestException('Journal already reversed');
    }
    const origLines = await this.lineRepo.find({ where: { journalId: orig.id } });
    const rev = await this.postJournal(actor, {
      outletId: orig.outletId,
      idempotencyKey: `rev:${orig.id}`,
      sourceType: 'reversal',
      sourceId: orig.id,
      description: `Reversal of ${orig.entryNumber}: ${reason || 'Cancelled'}`,
      lines: origLines.map((l) => ({
        accountId: l.accountId,
        debitPaise: l.creditPaise,
        creditPaise: l.debitPaise,
        memo: `Reversal: ${l.memo || ''}`.trim(),
      })),
    });
    orig.status = 'reversed';
    await this.journalRepo.save(orig);
    return rev;
  }

  async getTrialBalance(tenantId: string) {
    const accounts = await this.ensureDefaults(tenantId);
    // A reversed entry and its offsetting journal must both participate.
    const lines = await this.lineRepo.createQueryBuilder('line')
      .innerJoin(AccJournalEntryEntity, 'entry', 'entry.id = line.journalId')
      .where('entry.tenantId = :tenantId', { tenantId })
      .getMany();

    const totals = new Map<string, { debitPaise: number; creditPaise: number }>();
    for (const l of lines) {
      const prev = totals.get(l.accountId) || { debitPaise: 0, creditPaise: 0 };
      totals.set(l.accountId, {
        debitPaise: prev.debitPaise + l.debitPaise,
        creditPaise: prev.creditPaise + l.creditPaise,
      });
    }

    const rows = accounts.map((a) => {
      const t = totals.get(a.id) || { debitPaise: 0, creditPaise: 0 };
      return {
        accountId: a.id,
        code: a.code,
        name: a.name,
        category: a.category,
        debitPaise: t.debitPaise,
        creditPaise: t.creditPaise,
      };
    });

    const totalDebitPaise = rows.reduce((s, r) => s + r.debitPaise, 0);
    const totalCreditPaise = rows.reduce((s, r) => s + r.creditPaise, 0);
    return { rows, totalDebitPaise, totalCreditPaise, balanced: totalDebitPaise === totalCreditPaise };
  }

  async openCashSession(actor: AuthenticatedUser, body: { outletId?: string; openingCashPaise: number }) {
    assertPaise(body.openingCashPaise, 'openingCashPaise');
    const outletId = body.outletId || actor.outletId;
    const open = await this.cashRepo.findOne({ where: { tenantId: actor.tenantId, outletId, status: 'open' } });
    if (open) throw new BadRequestException('An open cash drawer session already exists');
    return this.cashRepo.save(
      this.cashRepo.create({
        tenantId: actor.tenantId,
        outletId,
        openedBy: actor.userId,
        openingCashPaise: body.openingCashPaise,
        expectedCashPaise: body.openingCashPaise,
        status: 'open',
      }),
    );
  }

  async closeCashSession(
    actor: AuthenticatedUser,
    sessionId: string,
    body: { actualCashPaise: number; varianceReason?: string },
  ) {
    assertPaise(body.actualCashPaise, 'actualCashPaise');
    const session = await this.cashRepo.findOne({ where: { id: sessionId, tenantId: actor.tenantId } });
    if (!session) throw new NotFoundException('Cash session not found');
    if (session.status === 'closed') throw new BadRequestException('Cash session already closed');
    const variance = body.actualCashPaise - session.expectedCashPaise;
    if (variance !== 0 && !body.varianceReason?.trim()) {
      throw new BadRequestException('Variance reason is required when actual cash differs from expected');
    }
    session.actualCashPaise = body.actualCashPaise;
    session.variancePaise = variance;
    session.varianceReason = body.varianceReason?.trim() || null;
    session.status = 'closed';
    session.closedAt = new Date();
    session.closedBy = actor.userId;
    return this.cashRepo.save(session);
  }

  async outletLedger(actor: AuthenticatedUser) {
    return this.dataSource.query(`
      SELECT j.id, j.entry_number AS "entryNumber", j.idempotency_key AS "idempotencyKey",
        j.posting_date AS "postingDate", j.source_type AS "sourceType", j.source_id AS "sourceId",
        j.description, j.status, j.total_debit_paise AS "totalDebitPaise",
        j.total_credit_paise AS "totalCreditPaise", j.created_at AS "createdAt",
        json_agg(json_build_object('accountId', 'acc-' || a.code, 'accountCode', a.code,
          'accountName', a.name, 'debitPaise', l.debit_paise, 'creditPaise', l.credit_paise,
          'memo', l.memo) ORDER BY a.code) AS lines
      FROM acc_journal_entries j
      JOIN acc_journal_lines l ON l.journal_id = j.id
      JOIN acc_accounts a ON a.id = l.account_id AND a.tenant_id = j.tenant_id
      WHERE j.tenant_id = $1 AND j.outlet_id = $2
      GROUP BY j.id ORDER BY j.created_at DESC
    `, [actor.tenantId, actor.outletId]);
  }

  listJournals(tenantId: string, outletId?: string) {
    return this.journalRepo.find({
      where: outletId ? { tenantId, outletId } : { tenantId },
      order: { createdAt: 'DESC' },
    });
  }

  listCashSessions(tenantId: string, outletId?: string) {
    return this.cashRepo.find({
      where: outletId ? { tenantId, outletId } : { tenantId },
      order: { openedAt: 'DESC' },
    });
  }

  async listReceivables(tenantId: string, customerId?: string) {
    if (!this.receivableRepo) return [];
    return this.receivableRepo.find({
      where: customerId ? { tenantId, customerId } : { tenantId },
      order: { createdAt: 'DESC' },
    });
  }

  async createCreditReceivable(
    actor: AuthenticatedUser,
    body: {
      orderId?: string;
      orderNumber?: string;
      invoiceNumber?: string;
      customerId: string;
      customerName: string;
      amountPaise: number;
      dueDate?: string;
      idempotencyKey?: string;
      postJournal?: boolean;
    },
  ) {
    assertPaise(body.amountPaise, 'amountPaise');
    if (body.amountPaise <= 0) throw new BadRequestException('Credit amount must be > 0');
    if (!body.customerId?.trim()) throw new BadRequestException('customerId is required');
    await this.ensureDefaults(actor.tenantId);

    const invoiceNumber = body.invoiceNumber || `KHATA-${body.orderNumber || Date.now().toString().slice(-6)}`;
    const idempotencyKey = body.idempotencyKey || `khata-create:${invoiceNumber}`;

    return this.dataSource.transaction(async (manager) => {
      const existing = await manager.findOne(AccReceivableEntity, {
        where: { tenantId: actor.tenantId, idempotencyKey },
      });
      if (existing) return existing;

      const dueDate = body.dueDate || new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
      const rec = await manager.save(
        AccReceivableEntity,
        manager.create(AccReceivableEntity, {
          tenantId: actor.tenantId,
          outletId: actor.outletId,
          orderId: body.orderId ?? null,
          customerId: body.customerId,
          customerName: body.customerName || 'Customer',
          invoiceNumber,
          totalPaise: body.amountPaise,
          paidPaise: 0,
          dueDate,
          status: 'open',
          idempotencyKey,
        }),
      );

      if (body.postJournal !== false) {
        await this.postJournal(actor, {
          outletId: actor.outletId,
          idempotencyKey: `khata-sale:${rec.id}`,
          sourceType: 'pos_sale',
          sourceId: body.orderId || rec.id,
          description: `Khata credit sale ${invoiceNumber} (${rec.customerName})`,
          lines: [
            { accountCode: '1100', debitPaise: body.amountPaise, creditPaise: 0 },
            { accountCode: '4001', debitPaise: 0, creditPaise: body.amountPaise },
          ],
        });
      }
      return rec;
    });
  }

  async collectReceivable(
    actor: AuthenticatedUser,
    receivableId: string,
    body: {
      amountPaise: number;
      method?: 'cash' | 'upi' | 'card' | 'bank';
      reference?: string;
      idempotencyKey: string;
    },
  ) {
    assertPaise(body.amountPaise, 'amountPaise');
    if (body.amountPaise <= 0) throw new BadRequestException('Collection amount must be > 0');
    if (!body.idempotencyKey?.trim()) throw new BadRequestException('idempotencyKey is required');
    await this.ensureDefaults(actor.tenantId);

    return this.dataSource.transaction(async (manager) => {
      const dupTx = await manager.findOne(AccReceivableTxEntity, {
        where: { tenantId: actor.tenantId, idempotencyKey: body.idempotencyKey },
      });
      if (dupTx) {
        const rec = await manager.findOne(AccReceivableEntity, {
          where: { id: receivableId, tenantId: actor.tenantId },
        });
        return { receivable: rec, transaction: dupTx, deduplicated: true };
      }

      const rec = await manager.findOne(AccReceivableEntity, {
        where: { id: receivableId, tenantId: actor.tenantId },
      });
      if (!rec) throw new NotFoundException('Receivable not found');
      if (rec.status === 'void') throw new BadRequestException('Cannot collect against a voided receivable');
      if (rec.paidPaise + body.amountPaise > rec.totalPaise) {
        throw new BadRequestException('Collection exceeds outstanding receivable balance');
      }

      rec.paidPaise += body.amountPaise;
      rec.status = rec.paidPaise >= rec.totalPaise ? 'paid' : 'partial';
      await manager.save(AccReceivableEntity, rec);

      const methodCodeMap = { cash: '1002', upi: '1020', card: '1021', online_gateway: '1010', bank: '1010' };
      const debitCode = methodCodeMap[body.method || 'cash'];
      const posted = await this.postJournal(actor, {
        outletId: rec.outletId,
        idempotencyKey: `khata-collect:${body.idempotencyKey}`,
        sourceType: 'customer_receipt',
        sourceId: rec.id,
        description: `Khata collection ${rec.invoiceNumber} (${rec.customerName})${body.reference ? ` · Ref ${body.reference}` : ''}`,
        lines: [
          { accountCode: debitCode, debitPaise: body.amountPaise, creditPaise: 0 },
          { accountCode: '1100', debitPaise: 0, creditPaise: body.amountPaise },
        ],
      });

      const tx = await manager.save(
        AccReceivableTxEntity,
        manager.create(AccReceivableTxEntity, {
          tenantId: actor.tenantId,
          outletId: rec.outletId,
          receivableId: rec.id,
          type: 'collection',
          method: body.method || 'cash',
          amountPaise: body.amountPaise,
          reference: body.reference ?? null,
          journalId: posted.journal.id,
          idempotencyKey: body.idempotencyKey,
          createdBy: actor.userId,
        }),
      );

      return { receivable: rec, transaction: tx, deduplicated: false };
    });
  }

  async adjustReceivableForOrder(
    actor: AuthenticatedUser,
    orderId: string,
    body: { action: 'void' | 'refund'; refundPaise?: number; reason?: string; idempotencyKey: string },
  ) {
    if (!body.idempotencyKey?.trim()) throw new BadRequestException('idempotencyKey is required');
    await this.ensureDefaults(actor.tenantId);

    return this.dataSource.transaction(async (manager) => {
      const dupTx = await manager.findOne(AccReceivableTxEntity, {
        where: { tenantId: actor.tenantId, idempotencyKey: body.idempotencyKey },
      });
      if (dupTx) return { adjusted: false, deduplicated: true };

      const recs = await manager.find(AccReceivableEntity, {
        where: { tenantId: actor.tenantId, orderId },
      });
      const active = recs.filter((r) => r.status !== 'void');
      if (active.length === 0) return { adjusted: false, deduplicated: false };

      for (const rec of active) {
        const isFullVoid = body.action === 'void' || (body.refundPaise ?? 0) >= rec.totalPaise;
        if (isFullVoid) {
          if (rec.paidPaise > 0) {
            const receiptJournals = await manager.find(AccJournalEntryEntity, {
              where: { tenantId: actor.tenantId, sourceType: 'customer_receipt', sourceId: rec.id, status: 'posted' },
            });
            for (const j of receiptJournals) {
              await this.reverseJournal(actor, j.id, body.reason || 'Credit order void/refund');
            }
          }
          rec.status = 'void';
          rec.notes = body.reason || 'Voided/Refunded';
          await manager.save(AccReceivableEntity, rec);

          await manager.save(
            AccReceivableTxEntity,
            manager.create(AccReceivableTxEntity, {
              tenantId: actor.tenantId,
              outletId: rec.outletId,
              receivableId: rec.id,
              type: 'void_reversal',
              method: 'adjustment',
              amountPaise: rec.totalPaise,
              reference: body.reason ?? null,
              idempotencyKey: `${body.idempotencyKey}:${rec.id}`,
              createdBy: actor.userId,
            }),
          );
        } else {
          const refundAmt = body.refundPaise ?? 0;
          assertPaise(refundAmt, 'refundPaise');
          const unpaid = Math.max(0, rec.totalPaise - rec.paidPaise);
          const creditReduction = Math.min(refundAmt, unpaid);
          if (creditReduction <= 0) continue;

          rec.totalPaise -= creditReduction;
          rec.status = rec.paidPaise >= rec.totalPaise ? 'paid' : 'partial';
          rec.notes = body.reason || 'Partial refund';
          await manager.save(AccReceivableEntity, rec);

          const posted = await this.postJournal(actor, {
            outletId: rec.outletId,
            idempotencyKey: `khata-refund:${body.idempotencyKey}:${rec.id}`,
            sourceType: 'sale_refund',
            sourceId: rec.id,
            description: `Partial refund on ${rec.invoiceNumber}: ${body.reason || 'Refund'}`,
            lines: [
              { accountCode: '4001', debitPaise: creditReduction, creditPaise: 0 },
              { accountCode: '1100', debitPaise: 0, creditPaise: creditReduction },
            ],
          });

          await manager.save(
            AccReceivableTxEntity,
            manager.create(AccReceivableTxEntity, {
              tenantId: actor.tenantId,
              outletId: rec.outletId,
              receivableId: rec.id,
              type: 'refund_adjustment',
              method: 'adjustment',
              amountPaise: creditReduction,
              reference: body.reason ?? null,
              journalId: posted.journal.id,
              idempotencyKey: `${body.idempotencyKey}:${rec.id}`,
              createdBy: actor.userId,
            }),
          );
        }
      }

      return { adjusted: true, deduplicated: false };
    });
  }

  async reconcileReceivables(tenantId: string) {
    const tb = await this.getTrialBalance(tenantId);
    const arRow = tb.rows.find((r) => r.code === '1100');
    const glBalancePaise = arRow ? arRow.debitPaise - arRow.creditPaise : 0;
    const recs = await this.listReceivables(tenantId);
    const nonVoid = recs.filter((r) => r.status !== 'void');
    const subledgerDuePaise = nonVoid.reduce((s, r) => s + Math.max(0, r.totalPaise - r.paidPaise), 0);
    return {
      glBalancePaise,
      subledgerDuePaise,
      variancePaise: glBalancePaise - subledgerDuePaise,
      reconciled: glBalancePaise === subledgerDuePaise,
      openCount: nonVoid.filter((r) => r.totalPaise > r.paidPaise).length,
    };
  }
}

@Controller('api/v1/accounting')
@RequirePermissions(PermissionKey.VIEW_REPORTS)
export class AccountingController {
  constructor(private readonly service: AccountingService) {}

  @Post('bootstrap')
  bootstrap(@CurrentUser() user: AuthenticatedUser) {
    return this.service.ensureDefaults(user.tenantId);
  }

  @Get('accounts')
  listAccounts(@CurrentUser() user: AuthenticatedUser) {
    return this.service.ensureDefaults(user.tenantId);
  }

  @Get('outlet-ledger')
  outletLedger(@CurrentUser() user: AuthenticatedUser) {
    return this.service.outletLedger(user);
  }

  @Get('journals')
  listJournals(@CurrentUser() user: AuthenticatedUser, @Query('outletId') outletId?: string) {
    return this.service.listJournals(user.tenantId, outletId);
  }

  @Post('journals')
  postJournal(@CurrentUser() user: AuthenticatedUser, @Body() body: any) {
    return this.service.postJournal(user, body);
  }

  @Post('journals/:id/reverse')
  reverseJournal(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body('reason') reason: string,
  ) {
    return this.service.reverseJournal(user, id, reason);
  }

  @Get('reports/trial-balance')
  trialBalance(@CurrentUser() user: AuthenticatedUser) {
    return this.service.getTrialBalance(user.tenantId);
  }

  @Get('reports/statements')
  async financialStatements(@CurrentUser() user: AuthenticatedUser) {
    const tb = await this.service.getTrialBalance(user.tenantId);
    let totalRevenuePaise = 0;
    let totalExpensePaise = 0;
    let totalAssetsPaise = 0;
    let totalLiabilitiesPaise = 0;
    let totalEquityPaise = 0;
    let outputGstPaise = 0;

    for (const r of tb.rows) {
      if (r.category === 'revenue') totalRevenuePaise += r.creditPaise - r.debitPaise;
      if (r.category === 'expense') totalExpensePaise += r.debitPaise - r.creditPaise;
      if (r.category === 'asset') totalAssetsPaise += r.debitPaise - r.creditPaise;
      if (r.category === 'liability') totalLiabilitiesPaise += r.creditPaise - r.debitPaise;
      if (r.category === 'equity') totalEquityPaise += r.creditPaise - r.debitPaise;
      if (r.code === '2201' || r.code === '2202' || r.code === '2203') {
        outputGstPaise += r.creditPaise - r.debitPaise;
      }
    }

    return {
      pnl: {
        totalRevenuePaise,
        totalExpensePaise,
        netProfitPaise: totalRevenuePaise - totalExpensePaise,
      },
      balanceSheet: {
        totalAssetsPaise,
        totalLiabilitiesPaise,
        totalEquityPaise,
        netProfitPaise: totalRevenuePaise - totalExpensePaise,
      },
      gst: {
        outputGstPaise,
      },
    };
  }

  @Get('cash-sessions')
  listCashSessions(@CurrentUser() user: AuthenticatedUser, @Query('outletId') outletId?: string) {
    return this.service.listCashSessions(user.tenantId, outletId);
  }

  @Post('cash-sessions/open')
  openCash(@CurrentUser() user: AuthenticatedUser, @Body() body: { outletId?: string; openingCashPaise: number }) {
    return this.service.openCashSession(user, body);
  }

  @Post('cash-sessions/:id/close')
  closeCash(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: { actualCashPaise: number; varianceReason?: string },
  ) {
    return this.service.closeCashSession(user, id, body);
  }

  @Get('receivables')
  @RequirePermissions(PermissionKey.SETTLE_BILL)
  listReceivables(@CurrentUser() user: AuthenticatedUser, @Query('customerId') customerId?: string) {
    return this.service.listReceivables(user.tenantId, customerId);
  }

  @Get('receivables/reconcile')
  reconcileReceivables(@CurrentUser() user: AuthenticatedUser) {
    return this.service.reconcileReceivables(user.tenantId);
  }

  @Post('receivables')
  @RequirePermissions(PermissionKey.SETTLE_BILL)
  createReceivable(
    @CurrentUser() user: AuthenticatedUser,
    @Body()
    body: {
      orderId?: string;
      orderNumber?: string;
      invoiceNumber?: string;
      customerId: string;
      customerName: string;
      amountPaise: number;
      dueDate?: string;
      idempotencyKey?: string;
      postJournal?: boolean;
    },
  ) {
    return this.service.createCreditReceivable(user, body);
  }

  @Post('receivables/:id/collect')
  @RequirePermissions(PermissionKey.SETTLE_BILL)
  collectReceivable(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body()
    body: {
      amountPaise: number;
      method?: 'cash' | 'upi' | 'card' | 'bank';
      reference?: string;
      idempotencyKey: string;
    },
  ) {
    return this.service.collectReceivable(user, id, body);
  }

  @Post('receivables/order/:orderId/adjust')
  @RequirePermissions(PermissionKey.SETTLE_BILL)
  adjustReceivable(
    @CurrentUser() user: AuthenticatedUser,
    @Param('orderId') orderId: string,
    @Body() body: { action: 'void' | 'refund'; refundPaise?: number; reason?: string; idempotencyKey: string },
  ) {
    return this.service.adjustReceivableForOrder(user, orderId, body);
  }
}

@Module({
  imports: [
    TypeOrmModule.forFeature([
      AccAccountEntity,
      AccFinancialPeriodEntity,
      AccJournalEntryEntity,
      AccJournalLineEntity,
      AccCashDrawerSessionEntity,
      AccReceivableEntity,
      AccReceivableTxEntity,
    ]),
    AuthModule,
  ],
  controllers: [AccountingController],
  providers: [AccountingService],
  exports: [AccountingService],
})
export class AccountingModule {}
