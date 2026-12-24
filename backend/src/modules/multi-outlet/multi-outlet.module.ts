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
import { AuthModule } from '../auth/auth.module';
import { AuthenticatedUser, CurrentUser, RequirePermissions } from '../auth/decorators/auth.decorators';
import { PermissionKey } from '../auth/constants/permissions.constant';
import { OutletEntity } from '../auth/entities/outlet.entity';
import { TenantEntity } from '../auth/entities/tenant.entity';
import { randomUUID } from 'node:crypto';
import { isUUID } from 'class-validator';
import { IngredientEntity, StockMovementEntity } from '../inventory/inventory.module';
import { OrderEntity } from '../orders/entities/order.entity';

@Entity('mo_organizations')
export class MoOrganizationEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Column({ type: 'varchar', length: 120 }) name!: string;
  @Column({ type: 'varchar', length: 32 }) code!: string;
  @Column({ type: 'varchar', length: 16, default: 'active' }) status!: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('mo_brands')
export class MoBrandEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Column({ name: 'organization_id', type: 'uuid' }) organizationId!: string;
  @Column({ type: 'varchar', length: 120 }) name!: string;
  @Column({ type: 'varchar', length: 32 }) code!: string;
  @Column({ type: 'varchar', length: 16, default: 'active' }) status!: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('mo_terminals')
@Index(['tenantId', 'terminalCode'], { unique: true })
export class MoTerminalEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ name: 'terminal_code', type: 'varchar', length: 40 }) terminalCode!: string;
  @Column({ type: 'varchar', length: 100 }) name!: string;
  @Column({ type: 'varchar', length: 16, default: 'active' }) status!: string;
  @Column({ name: 'last_seen_at', type: 'timestamptz', nullable: true }) lastSeenAt!: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('mo_transfers')
@Index(['tenantId', 'transferNumber'], { unique: true })
export class MoTransferEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Column({ name: 'transfer_number', type: 'varchar', length: 40 }) transferNumber!: string;
  @Column({ name: 'source_outlet_id', type: 'uuid' }) sourceOutletId!: string;
  @Column({ name: 'destination_outlet_id', type: 'uuid' }) destinationOutletId!: string;
  @Column({ type: 'varchar', length: 24, default: 'draft' }) status!: string;
  @Column({ type: 'jsonb', default: [] }) lines!: Array<{
    ingredientId: string;
    ingredientName: string;
    unit: string;
    requestedQty: number;
    dispatchedQty?: number;
    receivedQty?: number;
  }>;
  @Column({ name: 'requested_by', type: 'varchar', length: 80 }) requestedBy!: string;
  @Column({ name: 'approved_by', type: 'varchar', length: 80, nullable: true }) approvedBy!: string | null;
  @Column({ name: 'dispatched_by', type: 'varchar', length: 80, nullable: true }) dispatchedBy!: string | null;
  @Column({ name: 'received_by', type: 'varchar', length: 80, nullable: true }) receivedBy!: string | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

@Entity('mo_audit_logs')
export class MoAuditLogEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Column({ name: 'outlet_id', type: 'uuid', nullable: true }) outletId!: string | null;
  @Column({ name: 'user_id', type: 'varchar', length: 80 }) userId!: string;
  @Column({ name: 'entity_type', type: 'varchar', length: 48 }) entityType!: string;
  @Column({ name: 'entity_id', type: 'varchar', length: 80 }) entityId!: string;
  @Column({ type: 'varchar', length: 64 }) action!: string;
  @Column({ type: 'jsonb', default: {} }) payload!: Record<string, unknown>;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Injectable()
export class MultiOutletService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(MoOrganizationEntity) private readonly orgRepo: Repository<MoOrganizationEntity>,
    @InjectRepository(MoBrandEntity) private readonly brandRepo: Repository<MoBrandEntity>,
    @InjectRepository(MoTerminalEntity) private readonly termRepo: Repository<MoTerminalEntity>,
    @InjectRepository(MoTransferEntity) private readonly transferRepo: Repository<MoTransferEntity>,
    @InjectRepository(MoAuditLogEntity) private readonly auditRepo: Repository<MoAuditLogEntity>,
    @InjectRepository(OutletEntity) private readonly outletRepo: Repository<OutletEntity>,
    @InjectRepository(OrderEntity) private readonly orderRepo: Repository<OrderEntity>,
  ) {}

  async getHierarchy(tenantId: string) {
    const [organizations, brands, outlets, terminals] = await Promise.all([
      this.orgRepo.find({ where: { tenantId } }),
      this.brandRepo.find({ where: { tenantId } }),
      this.outletRepo.find({ where: { tenantId } }),
      this.termRepo.find({ where: { tenantId } }),
    ]);
    return { organizations, brands, outlets, terminals };
  }

  async createOrganization(actor: AuthenticatedUser, body: { name: string; code: string }) {
    const org = await this.orgRepo.save(
      this.orgRepo.create({ tenantId: actor.tenantId, name: body.name, code: body.code.toUpperCase() }),
    );
    await this.auditRepo.save(
      this.auditRepo.create({
        tenantId: actor.tenantId,
        userId: actor.userId,
        entityType: 'organization',
        entityId: org.id,
        action: 'organization.created',
        payload: { name: org.name, code: org.code },
      }),
    );
    return org;
  }

  async createBrand(actor: AuthenticatedUser, body: { organizationId?: string; name: string; code?: string }) {
    const { tenantId, userId } = actor;
    const name = body.name?.trim();
    if (!name || name.length > 120) throw new BadRequestException('Enter a valid brand name');
    return this.dataSource.transaction(async (manager) => {
      const tenant = await manager.findOneOrFail(TenantEntity, { where: { id: tenantId }, lock: { mode: 'pessimistic_write' } });
      if (body.organizationId && !isUUID(body.organizationId)) throw new BadRequestException('Invalid organization');
      let org = await manager.findOne(MoOrganizationEntity, {
        where: { tenantId, ...(body.organizationId && { id: body.organizationId }) }, order: { createdAt: 'ASC' },
      });
      if (!org && body.organizationId) throw new NotFoundException('Organization not found');
      if (!org) org = await manager.save(MoOrganizationEntity, { tenantId, name: tenant.businessName.slice(0, 120), code: 'MAIN' });
      if (await manager.existsBy(MoBrandEntity, { tenantId, organizationId: org.id, name })) {
        throw new BadRequestException('Brand already exists');
      }
      const code = (body.code?.trim() || randomUUID().slice(0, 8)).toUpperCase().slice(0, 32);
      const brand = await manager.save(MoBrandEntity, { tenantId, organizationId: org.id, name, code });
      await manager.insert(MoAuditLogEntity, { tenantId, userId, action: 'brand.created', entityType: 'brand', entityId: brand.id });
      return brand;
    });
  }

  async createTerminal(actor: AuthenticatedUser, body: { outletId: string; terminalCode: string; name: string }) {
    const { tenantId, userId } = actor;
    const terminalCode = body.terminalCode?.trim().toUpperCase();
    const name = body.name?.trim();
    if (!terminalCode || terminalCode.length > 40 || !name || name.length > 100 || !isUUID(body.outletId)) {
      throw new BadRequestException('Enter a valid outlet, terminal code and name');
    }
    if (!await this.outletRepo.existsBy({ tenantId, id: body.outletId, isActive: true })) throw new NotFoundException('Outlet not found');
    if (await this.termRepo.existsBy({ tenantId, terminalCode })) throw new BadRequestException('Terminal code already exists');
    const terminal = await this.termRepo.save({ tenantId, outletId: body.outletId, name, terminalCode });
    await this.auditRepo.insert({ tenantId, userId, outletId: body.outletId, entityId: terminal.id, action: 'terminal.created', entityType: 'terminal' });
    return terminal;
  }

  async createTransfer(
    actor: AuthenticatedUser,
    body: {
      sourceOutletId: string;
      destinationOutletId: string;
      lines: MoTransferEntity['lines'];
    },
  ) {
    if (body.sourceOutletId === body.destinationOutletId) {
      throw new BadRequestException('Source and destination outlets must differ');
    }
    const { tenantId, userId } = actor;
    const { sourceOutletId, destinationOutletId, lines } = body;
    if (![sourceOutletId, destinationOutletId].every((id) => isUUID(id)) ||
        !Array.isArray(lines) || !lines.length || lines.length > 100 ||
        lines.some((l) => !isUUID(l?.ingredientId) || !Number.isSafeInteger(l.requestedQty) || l.requestedQty <= 0 || l.requestedQty > 2147483647)) {
      throw new BadRequestException('Select two outlets, stock items and positive whole quantities');
    }
    return this.dataSource.transaction(async (manager) => {
      await manager.findOneOrFail(TenantEntity, { where: { id: tenantId }, lock: { mode: 'pessimistic_write' } });
      const outlets = await manager.count(OutletEntity, {
        where: [sourceOutletId, destinationOutletId].map((id) => ({ id, tenantId, isActive: true })),
      });
      if (outlets !== 2) throw new NotFoundException('Select two active outlets');
      const ingredients = await manager.find(IngredientEntity, {
        where: lines.map((l) => ({ id: l.ingredientId, tenantId, outletId: sourceOutletId })),
      });
      if (ingredients.length !== lines.length) throw new BadRequestException('Invalid or repeated stock item');
      const normalized = lines.map(({ ingredientId, requestedQty }) => {
        const item = ingredients.find((i) => i.id === ingredientId)!;
        return { ingredientId, ingredientName: item.name, unit: item.unit, requestedQty };
      });
      const count = await manager.count(MoTransferEntity, { where: { tenantId } });
      const transferNumber = 'TRF-' + String(count + 1).padStart(5, '0');
      const transfer = await manager.save(MoTransferEntity, {
        tenantId, transferNumber, sourceOutletId, destinationOutletId,
        status: 'draft', lines: normalized, requestedBy: userId,
      });
      await manager.insert(MoAuditLogEntity, {
        tenantId, userId, outletId: sourceOutletId, entityType: 'transfer', entityId: transfer.id, action: 'transfer.created',
      });
      return transfer;
    });
  }

  async transitionTransfer(actor: AuthenticatedUser, id: string, action: string) {
    return this.dataSource.transaction(async (manager) => {
      const tr = await manager.findOne(MoTransferEntity, { where: { id, tenantId: actor.tenantId }, lock: { mode: 'pessimistic_write' } });
      if (!tr) throw new NotFoundException('Transfer not found');

      if (action === 'submit' && tr.status === 'draft') tr.status = 'submitted';
      else if (action === 'approve' && tr.status === 'submitted') {
        tr.status = 'approved';
        tr.approvedBy = actor.userId;
      } else if (action === 'dispatch' && tr.status === 'approved') {
        tr.status = 'dispatched';
        tr.dispatchedBy = actor.userId;
        for (const l of tr.lines) {
          const qty = l.requestedQty;
          const where = { tenantId: actor.tenantId, outletId: tr.sourceOutletId };
          const stock = await manager.findOne(IngredientEntity, {
            where: { ...where, id: l.ingredientId }, lock: { mode: 'pessimistic_write' },
          });
          if (!stock || !Number.isSafeInteger(qty) || qty <= 0) throw new BadRequestException('Invalid source stock');
          const balance = await manager.sum(StockMovementEntity, 'deltaQty', { ...where, ingredientId: l.ingredientId });
          if ((balance || 0) < qty) throw new BadRequestException('Insufficient stock for ' + stock.name);
          l.dispatchedQty = qty;
          await manager.save(
            StockMovementEntity,
            manager.create(StockMovementEntity, {
              tenantId: actor.tenantId,
              outletId: tr.sourceOutletId,
              ingredientId: l.ingredientId,
              movementType: 'transfer_out',
              deltaQty: -Math.abs(qty),
              referenceId: tr.id,
              reason: `Transfer ${tr.transferNumber} dispatched`,
            }),
          );
        }
      } else if (action === 'receive' && tr.status === 'dispatched') {
        tr.status = 'received';
        tr.receivedBy = actor.userId;
        const tenantId = actor.tenantId;
        const outletId = tr.destinationOutletId;
        const destination = await manager.findOne(OutletEntity, {
          where: { tenantId, id: outletId, isActive: true }, lock: { mode: 'pessimistic_write' },
        });
        if (!destination) throw new BadRequestException('Destination outlet is inactive');
        for (const l of tr.lines) {
          const qty = l.dispatchedQty ?? l.requestedQty;
          const item = await manager.findOneBy(IngredientEntity, { id: l.ingredientId, outletId: tr.sourceOutletId, tenantId });
          if (!item || !Number.isSafeInteger(qty) || qty <= 0) throw new BadRequestException('Invalid transfer stock');
          const matches = await manager.find(IngredientEntity, {
            where: { tenantId, outletId, unit: item.unit, ...(item.sku ? { sku: item.sku } : { name: item.name }) }, take: 2,
          });
          if (matches.length > 1) throw new BadRequestException('Multiple destination items match ' + item.name);
          const target = matches[0] ?? await manager.save(IngredientEntity, {
            tenantId, outletId, name: item.name, sku: item.sku, unit: item.unit, costPerUnitPaise: item.costPerUnitPaise,
          });
          l.receivedQty = qty;
          await manager.save(
            StockMovementEntity,
            manager.create(StockMovementEntity, {
              tenantId: actor.tenantId,
              outletId: tr.destinationOutletId,
              ingredientId: target.id,
              movementType: 'transfer_in',
              deltaQty: Math.abs(qty),
              referenceId: tr.id,
              reason: `Transfer ${tr.transferNumber} received`,
            }),
          );
        }
      } else if (action === 'reconcile' && tr.status === 'received') {
        tr.status = 'reconciled';
      } else {
        throw new BadRequestException(`Cannot ${action} transfer in ${tr.status} state`);
      }

      await manager.insert(MoAuditLogEntity, {
        tenantId: actor.tenantId, userId: actor.userId, outletId: tr.sourceOutletId,
        entityType: 'transfer', entityId: tr.id, action: 'transfer.' + tr.status,
      });
      return manager.save(MoTransferEntity, tr);
    });
  }

  async getConsolidatedReport(tenantId: string) {
    const [outlets, sales, expenses, pendingTransfers] = await Promise.all([
      this.outletRepo.find({ where: { tenantId }, select: { id: true, name: true, code: true }, order: { name: 'ASC' } }),
      this.orderRepo.createQueryBuilder('o')
        .select('o.outletId', 'id').addSelect('COUNT(*)', 'count')
        .addSelect('SUM(o.totalPaise)', 'sales').addSelect('SUM(o.gstPaise)', 'gst')
        .where({ tenantId, paymentMode: 'live', status: 'settled' }).groupBy('o.outletId').getRawMany(),
      this.dataSource.query('SELECT outlet_id AS id, SUM(amount_paise) AS amount FROM expenses WHERE tenant_id = $1 GROUP BY outlet_id', [tenantId]),
      this.transferRepo.createQueryBuilder('tr').where({ tenantId })
        .andWhere("tr.status IN ('draft', 'submitted', 'approved', 'dispatched', 'in_transit')").getCount(),
    ]);
    const byOutlet = outlets.map((outlet) => {
      const row = sales.find((r) => r.id === outlet.id);
      const grossSalesPaise = Number(row?.sales || 0);
      const gstPaise = Number(row?.gst || 0);
      const netSalesPaise = grossSalesPaise - gstPaise;
      const expensesPaise = Number(expenses.find((r: { id: string }) => r.id === outlet.id)?.amount || 0);
      return {
        outletId: outlet.id, outletCode: outlet.code, outletName: outlet.name, orderCount: Number(row?.count || 0),
        grossSalesPaise, gstPaise, netSalesPaise, expensesPaise, netProfitPaise: netSalesPaise - expensesPaise,
      };
    });
    return {
      outletCount: outlets.length, pendingTransfers,
      totalOrders: byOutlet.reduce((n, row) => n + row.orderCount, 0),
      totalSalesPaise: byOutlet.reduce((n, row) => n + row.grossSalesPaise, 0),
      byOutlet,
    };
  }

  listTransfers(tenantId: string) {
    return this.transferRepo.find({ where: { tenantId }, order: { createdAt: 'DESC' } });
  }

  listAuditLogs(tenantId: string) {
    return this.auditRepo.find({ where: { tenantId }, order: { createdAt: 'DESC' }, take: 100 });
  }
}

@Controller('api/v1/multi-outlet')
export class MultiOutletController {
  constructor(private readonly service: MultiOutletService) {}

  @RequirePermissions(PermissionKey.MANAGE_OUTLETS)
  @Get('hierarchy')
  hierarchy(@CurrentUser() user: AuthenticatedUser) {
    return this.service.getHierarchy(user.tenantId);
  }

  @Post('organizations')
  @RequirePermissions(PermissionKey.MANAGE_OUTLETS)
  createOrg(@CurrentUser() user: AuthenticatedUser, @Body() body: { name: string; code: string }) {
    return this.service.createOrganization(user, body);
  }

  @Post('brands')
  @RequirePermissions(PermissionKey.MANAGE_OUTLETS)
  createBrand(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { organizationId?: string; name: string; code?: string },
  ) {
    return this.service.createBrand(user, body);
  }

  @Post('terminals')
  @RequirePermissions(PermissionKey.MANAGE_OUTLETS)
  createTerminal(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { outletId: string; terminalCode: string; name: string },
  ) {
    return this.service.createTerminal(user, body);
  }

  @RequirePermissions(PermissionKey.MANAGE_STOCK)
  @Get('transfers')
  listTransfers(@CurrentUser() user: AuthenticatedUser) {
    return this.service.listTransfers(user.tenantId);
  }

  @Post('transfers')
  @RequirePermissions(PermissionKey.MANAGE_STOCK)
  createTransfer(@CurrentUser() user: AuthenticatedUser, @Body() body: any) {
    return this.service.createTransfer(user, body);
  }

  @Post('transfers/:id/:action')
  @RequirePermissions(PermissionKey.MANAGE_STOCK)
  transitionTransfer(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Param('action') action: string,
  ) {
    return this.service.transitionTransfer(user, id, action);
  }

  @RequirePermissions(PermissionKey.MANAGE_OUTLETS)
  @Get('reports/consolidated')
  consolidated(@CurrentUser() user: AuthenticatedUser) {
    return this.service.getConsolidatedReport(user.tenantId);
  }

  @RequirePermissions(PermissionKey.MANAGE_OUTLETS)
  @Get('audit-logs')
  auditLogs(@CurrentUser() user: AuthenticatedUser) {
    return this.service.listAuditLogs(user.tenantId);
  }
}

@Module({
  imports: [
    TypeOrmModule.forFeature([
      MoOrganizationEntity,
      MoBrandEntity,
      MoTerminalEntity,
      MoTransferEntity,
      MoAuditLogEntity,
      OutletEntity,
      StockMovementEntity,
      OrderEntity,
    ]),
    AuthModule,
  ],
  controllers: [MultiOutletController],
  providers: [MultiOutletService],
  exports: [MultiOutletService],
})
export class MultiOutletModule {}
