import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Repository,
} from 'typeorm';
import { assertPaise } from '../../common/money.util';
import { AuthModule } from '../auth/auth.module';
import { AuthenticatedUser, CurrentUser } from '../auth/decorators/auth.decorators';

@Entity('customers')
@Index(['tenantId', 'phone'], { unique: true })
export class CustomerEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ type: 'varchar', length: 120 }) name!: string;
  @Column({ type: 'varchar', length: 20 }) phone!: string;
  @Column({ type: 'varchar', length: 120, nullable: true }) email!: string | null;
  @Column({ type: 'varchar', length: 10, nullable: true }) birthday!: string | null;
  @Column({ type: 'varchar', length: 10, nullable: true }) anniversary!: string | null;
  @Column({ type: 'varchar', length: 24, default: 'silver' }) tier!: 'silver' | 'gold' | 'platinum';
  @Column({ name: 'total_visits', type: 'int', default: 0 }) totalVisits!: number;
  @Column({ name: 'lifetime_spend_paise', type: 'int', default: 0 }) lifetimeSpendPaise!: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('loyalty_ledger')
export class LoyaltyLedgerEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ name: 'customer_id', type: 'uuid' }) customerId!: string;
  @Column({ name: 'delta_points', type: 'int' }) deltaPoints!: number;
  @Column({ type: 'varchar', length: 120 }) reason!: string;
  @Column({ name: 'order_id', type: 'uuid', nullable: true }) orderId!: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('wallet_ledger')
export class WalletLedgerEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ name: 'customer_id', type: 'uuid' }) customerId!: string;
  @Column({ name: 'delta_paise', type: 'int' }) deltaPaise!: number;
  @Column({ type: 'varchar', length: 120 }) reason!: string;
  @Column({ name: 'order_id', type: 'uuid', nullable: true }) orderId!: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Injectable()
export class CrmService {
  constructor(
    @InjectRepository(CustomerEntity) private readonly custRepo: Repository<CustomerEntity>,
    @InjectRepository(LoyaltyLedgerEntity) private readonly loyaltyRepo: Repository<LoyaltyLedgerEntity>,
    @InjectRepository(WalletLedgerEntity) private readonly walletRepo: Repository<WalletLedgerEntity>,
  ) {}

  async upsertCustomer(
    actor: AuthenticatedUser,
    body: { name: string; phone: string; email?: string; birthday?: string; anniversary?: string },
  ) {
    let customer = await this.custRepo.findOne({ where: { tenantId: actor.tenantId, phone: body.phone } });
    if (!customer) {
      customer = this.custRepo.create({
        tenantId: actor.tenantId,
        outletId: actor.outletId,
        name: body.name,
        phone: body.phone,
        email: body.email ?? null,
        birthday: body.birthday ?? null,
        anniversary: body.anniversary ?? null,
      });
    } else {
      customer.name = body.name;
      if (body.email) customer.email = body.email;
    }
    return this.custRepo.save(customer);
  }

  async listCustomers(tenantId: string, report = false) {
    const [customers, loyalty, wallets] = await Promise.all([
      this.custRepo.find({
        where: { tenantId }, order: { createdAt: 'DESC' },
        select: report ? ['id', 'name', 'phone'] : ['id', 'outletId', 'name', 'phone', 'email', 'birthday', 'anniversary', 'tier', 'totalVisits', 'lifetimeSpendPaise', 'createdAt'],
      }),
      this.loyaltyRepo.find({ where: { tenantId }, select: ['customerId', 'deltaPoints'] }),
      report ? [] : this.walletRepo.find({ where: { tenantId }, select: ['customerId', 'deltaPaise'] }),
    ]);

    const ptsMap = new Map<string, number>();
    for (const l of loyalty) ptsMap.set(l.customerId, (ptsMap.get(l.customerId) ?? 0) + l.deltaPoints);

    const walMap = new Map<string, number>();
    for (const w of wallets) walMap.set(w.customerId, (walMap.get(w.customerId) ?? 0) + w.deltaPaise);

    return customers.map((c) => ({
      ...c,
      loyaltyPoints: ptsMap.get(c.id) ?? 0,
      ...(!report && { walletBalancePaise: walMap.get(c.id) ?? 0 }),
    }));
  }

  async addLoyalty(actor: AuthenticatedUser, customerId: string, deltaPoints: number, reason: string, orderId?: string) {
    const cust = await this.custRepo.findOne({ where: { id: customerId, tenantId: actor.tenantId } });
    if (!cust) throw new NotFoundException('Customer not found');

    if (deltaPoints < 0) {
      const entries = await this.loyaltyRepo.find({ where: { tenantId: actor.tenantId, customerId } });
      const bal = entries.reduce((s, e) => s + e.deltaPoints, 0);
      if (bal + deltaPoints < 0) throw new BadRequestException('Insufficient loyalty points');
    }

    return this.loyaltyRepo.save(
      this.loyaltyRepo.create({
        tenantId: actor.tenantId,
        outletId: actor.outletId,
        customerId,
        deltaPoints,
        reason,
        orderId: orderId ?? null,
      }),
    );
  }

  async addWalletTx(actor: AuthenticatedUser, customerId: string, deltaPaise: number, reason: string, orderId?: string) {
    const cust = await this.custRepo.findOne({ where: { id: customerId, tenantId: actor.tenantId } });
    if (!cust) throw new NotFoundException('Customer not found');
    if (deltaPaise > 0) assertPaise(deltaPaise, 'deltaPaise');

    if (deltaPaise < 0) {
      const entries = await this.walletRepo.find({ where: { tenantId: actor.tenantId, customerId } });
      const bal = entries.reduce((s, e) => s + e.deltaPaise, 0);
      if (bal + deltaPaise < 0) throw new BadRequestException('Insufficient wallet balance');
    }

    return this.walletRepo.save(
      this.walletRepo.create({
        tenantId: actor.tenantId,
        outletId: actor.outletId,
        customerId,
        deltaPaise,
        reason,
        orderId: orderId ?? null,
      }),
    );
  }
}

@Controller('api/v1/customers')
export class CrmController {
  constructor(private readonly crmService: CrmService) {}

  @Post()
  upsert(@CurrentUser() u: AuthenticatedUser, @Body() body: any) {
    return this.crmService.upsertCustomer(u, body);
  }

  @Get()
  list(@CurrentUser() u: AuthenticatedUser, @Query('view') view?: string) {
    return this.crmService.listCustomers(u.tenantId, view === 'report');
  }

  @Get(':id/ledger')
  async ledger(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string) {
    const [customer, loyaltyLedger, walletLedger] = await Promise.all([
      this.crmService['custRepo'].findOne({ where: { id, tenantId: u.tenantId } }),
      this.crmService['loyaltyRepo'].find({
        where: { tenantId: u.tenantId, customerId: id },
        order: { createdAt: 'DESC' },
      }),
      this.crmService['walletRepo'].find({
        where: { tenantId: u.tenantId, customerId: id },
        order: { createdAt: 'DESC' },
      }),
    ]);
    if (!customer) throw new NotFoundException('Customer not found');
    return {
      customer,
      loyaltyPoints: loyaltyLedger.reduce((s, l) => s + l.deltaPoints, 0),
      walletBalancePaise: walletLedger.reduce((s, w) => s + w.deltaPaise, 0),
      loyaltyLedger,
      walletLedger,
    };
  }

  @Post(':id/loyalty')
  loyalty(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: { deltaPoints: number; reason: string; orderId?: string },
  ) {
    return this.crmService.addLoyalty(u, id, body.deltaPoints, body.reason, body.orderId);
  }

  @Post(':id/wallet')
  wallet(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: { deltaPaise: number; reason: string; orderId?: string },
  ) {
    return this.crmService.addWalletTx(u, id, body.deltaPaise, body.reason, body.orderId);
  }
}

@Module({
  imports: [AuthModule, TypeOrmModule.forFeature([CustomerEntity, LoyaltyLedgerEntity, WalletLedgerEntity])],
  controllers: [CrmController],
  providers: [CrmService],
  exports: [CrmService],
})
export class CrmModule {}
