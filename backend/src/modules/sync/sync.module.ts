import {
  Controller,
  ForbiddenException,
  Get,
  Injectable,
  Module,
  Query,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';
import {
  AccAccountEntity,
  AccCashDrawerSessionEntity,
  AccJournalEntryEntity,
  AccountingModule,
  AccountingService,
} from '../accounting/accounting.module';
import { PermissionKey } from '../auth/constants/permissions.constant';
import { AuthModule } from '../auth/auth.module';
import { AuthenticatedUser, CurrentUser } from '../auth/decorators/auth.decorators';
import { OutletEntity } from '../auth/entities/outlet.entity';
import { registerItemFields } from '../menu/menu-response';
import { CustomerEntity } from '../crm/crm.module';
import { CouponEntity } from '../growth/growth.module';
import {
  IngredientEntity,
  PurchaseOrderEntity,
  RecipeEntity,
  SupplierEntity,
} from '../inventory/inventory.module';
import { CategoryEntity } from '../menu/entities/category.entity';
import { MenuItemEntity } from '../menu/entities/menu-item.entity';
import {
  MoBrandEntity,
  MoOrganizationEntity,
  MoTerminalEntity,
  MoTransferEntity,
} from '../multi-outlet/multi-outlet.module';
import {
  OnlineMenuSettingsEntity,
  OnlineOrderEntity,
  QrCodeEntity,
} from '../online-ordering/online-ordering.module';
import { AreaEntity } from '../orders/entities/area.entity';
import { TableEntity } from '../orders/entities/table.entity';

@Injectable()
export class SyncHydrationService {
  constructor(
    private readonly accountingService: AccountingService,
    @InjectRepository(OutletEntity) private readonly outletRepo: Repository<OutletEntity>,
    @InjectRepository(CategoryEntity) private readonly catRepo: Repository<CategoryEntity>,
    @InjectRepository(MenuItemEntity) private readonly itemRepo: Repository<MenuItemEntity>,
    @InjectRepository(AreaEntity) private readonly areaRepo: Repository<AreaEntity>,
    @InjectRepository(TableEntity) private readonly tableRepo: Repository<TableEntity>,
    @InjectRepository(IngredientEntity) private readonly ingRepo: Repository<IngredientEntity>,
    @InjectRepository(RecipeEntity) private readonly recipeRepo: Repository<RecipeEntity>,
    @InjectRepository(SupplierEntity) private readonly supRepo: Repository<SupplierEntity>,
    @InjectRepository(PurchaseOrderEntity) private readonly poRepo: Repository<PurchaseOrderEntity>,
    @InjectRepository(CustomerEntity) private readonly custRepo: Repository<CustomerEntity>,
    @InjectRepository(CouponEntity) private readonly couponRepo: Repository<CouponEntity>,
    @InjectRepository(AccAccountEntity) private readonly accRepo: Repository<AccAccountEntity>,
    @InjectRepository(AccJournalEntryEntity) private readonly journalRepo: Repository<AccJournalEntryEntity>,
    @InjectRepository(AccCashDrawerSessionEntity) private readonly cashRepo: Repository<AccCashDrawerSessionEntity>,
    @InjectRepository(MoOrganizationEntity) private readonly orgRepo: Repository<MoOrganizationEntity>,
    @InjectRepository(MoBrandEntity) private readonly brandRepo: Repository<MoBrandEntity>,
    @InjectRepository(MoTerminalEntity) private readonly termRepo: Repository<MoTerminalEntity>,
    @InjectRepository(MoTransferEntity) private readonly transferRepo: Repository<MoTransferEntity>,
    @InjectRepository(QrCodeEntity) private readonly qrRepo: Repository<QrCodeEntity>,
    @InjectRepository(OnlineMenuSettingsEntity) private readonly omsRepo: Repository<OnlineMenuSettingsEntity>,
    @InjectRepository(OnlineOrderEntity) private readonly onlineOrderRepo: Repository<OnlineOrderEntity>,
  ) {}

  async hydrate(actor: AuthenticatedUser, requestedOutletId?: string, since?: string, profile?: string) {
    const outletId = requestedOutletId || actor.outletId;
    const canManage = actor.permissions.includes(PermissionKey.MANAGE_OUTLETS);
    if (outletId !== actor.outletId && !canManage) throw new ForbiddenException('Outlet access denied');
    const outlet = await this.outletRepo.findOne({
      where: { id: outletId, tenantId: actor.tenantId, isActive: true }, select: { id: true },
    });
    if (!outlet) {
      throw new ForbiddenException('Outlet does not belong to authenticated tenant');
    }

    // Capture the watermark before reading, so concurrent changes will be included next time.
    const serverTimestamp = new Date().toISOString();
    const has=(...keys:string[])=>!actor.features || keys.some(k=>actor.features!.includes(k));
    const any=(...permissions:string[])=>permissions.some(p=>actor.permissions.includes(p));
    const sales=any('create_order','settle_bill');
    const reports=any('view_reports');
    const workspace = !actor.permissions.includes(PermissionKey.MANAGE_DEVICES) || !has('cloud_backup') || profile === 'workspace' || profile === 'register';
    const skipCatalog = profile === 'register' || !has('pos','orders','menu','tables','inventory','online_orders','reports','home');
    const sinceDate = since && !Number.isNaN(Date.parse(since)) ? new Date(since) : null;
    const skipMenu = skipCatalog || (workspace && !!sinceDate);

    const [
      outlets,
      categories,
      menuItems,
      areas,
      tables,
      customers,
      coupons,
      accounts,
      organizations,
      brands,
      terminals,
      transfers,
      qrCodes,
      onlineMenuSettings,
      onlineOrders,
    ] = await Promise.all([
      this.outletRepo.find({ where: { tenantId: actor.tenantId, ...(!canManage && { id: outletId }) } }),
      skipMenu ? [] : this.catRepo.find({ select: ['id', 'name', 'sortOrder'], where: { tenantId: actor.tenantId, outletId }, order: { sortOrder: 'ASC' } }),
      skipMenu ? [] : this.itemRepo.find({
        select: workspace ? registerItemFields : undefined,
        where: sinceDate
          ? { tenantId: actor.tenantId, outletId, updatedAt: MoreThanOrEqual(sinceDate) }
          : { tenantId: actor.tenantId, outletId },
      }),
      skipCatalog ? [] : this.areaRepo.find({ select: ['id', 'name'], where: { tenantId: actor.tenantId, outletId } }),
      skipCatalog ? [] : this.tableRepo.find({ select: ['id', 'areaId', 'code', 'name', 'capacity', 'status', 'activeOrderId', 'mergedIntoTableId'], where: { tenantId: actor.tenantId, outletId } }),
      (!sales&&!reports)||!has('loyalty') ? [] : this.custRepo.find({ where: { tenantId: actor.tenantId }, take: 250, order: { createdAt: 'DESC' } }),
      (!sales&&!reports)||!has('adstudio') ? [] : this.couponRepo.find({ where: { tenantId: actor.tenantId } }),
      (!sales&&!reports)||!has('accounting','orders','pos','expenses') ? [] : this.accountingService.ensureDefaults(actor.tenantId),
      workspace || !canManage || !has('multi_outlet') ? [] : this.orgRepo.find({ where: { tenantId: actor.tenantId } }),
      workspace || !canManage || !has('multi_outlet') ? [] : this.brandRepo.find({ where: { tenantId: actor.tenantId } }),
      workspace || !canManage || !has('multi_outlet') ? [] : this.termRepo.find({ where: { tenantId: actor.tenantId } }),
      workspace || !canManage || !has('multi_outlet') ? [] : this.transferRepo.find({ where: { tenantId: actor.tenantId }, take: 100, order: { createdAt: 'DESC' } }),
      workspace || !any('edit_menu') || !has('online_orders') ? [] : this.qrRepo.find({ where: { tenantId: actor.tenantId, outletId } }),
      workspace || !any('edit_menu') || !has('online_orders') ? [] : this.omsRepo.find({ where: { tenantId: actor.tenantId, outletId } }),
      workspace || !sales || !has('online_orders') ? [] : this.onlineOrderRepo.find({
        where: sinceDate
          ? { tenantId: actor.tenantId, outletId, updatedAt: MoreThanOrEqual(sinceDate) }
          : { tenantId: actor.tenantId, outletId },
        take: 150,
        order: { createdAt: 'DESC' },
      }),
    ]);

    // Only send fields consumed by cloudHydrationService. Menu items, customers,
    // online orders and settings are stored as complete records by the client.
    const pick = (record: object, keys: string[]) => Object.fromEntries(
      keys.filter((key) => key in record).map((key) => [key, (record as any)[key]]),
    );
    return {
      serverTimestamp,
      incremental: Boolean(sinceDate),
      scope: { tenantId: actor.tenantId, outletId },
      outlets: outlets.map((o) => pick(o, ['id', 'organizationId', 'brandId', 'name', 'outletCode', 'code', 'isActive', 'phone', 'outletType', 'city', 'country', 'timezone', 'currency', 'address', 'gstin', 'status', 'isDefault', 'settingsOverrides', 'createdAt'])),
      categories: skipMenu ? undefined : categories.map((c) => pick(c, ['id', 'name', 'sortOrder'])),
      menuItems: skipMenu ? undefined : menuItems,
      areas: skipCatalog ? undefined : areas.map((a) => pick(a, ['id', 'name'])),
      tables: skipCatalog ? undefined : tables.map((t) => pick(t, ['id', 'areaId', 'code', 'name', 'capacity', 'status', 'activeOrderId', 'mergedIntoTableId'])),
      customers,
      coupons: coupons.map((c) => pick(c, ['id', 'code', 'name', 'discountType', 'discountValue', 'minOrderPaise', 'minBillPaise', 'usageLimit', 'perCustomerLimit', 'usedCount', 'startDate', 'endDate', 'expiresAt', 'eligibleOrderTypes', 'eligibleOutletIds', 'eligibleCategoryIds', 'eligibleItemIds', 'eligibleTierIds', 'isActive', 'createdAt'])),
      accounts: accounts.map((a) => pick(a, ['id', 'code', 'name', 'category', 'subType', 'openingBalancePaise', 'isSystem', 'isActive', 'createdAt'])),
      organizations: workspace || !canManage || !has('multi_outlet') ? undefined : organizations.map((o) => pick(o, ['id', 'name', 'code', 'status', 'createdAt'])),
      brands: workspace || !canManage || !has('multi_outlet') ? undefined : brands.map((b) => pick(b, ['id', 'organizationId', 'name', 'code', 'status', 'createdAt'])),
      terminals: workspace || !canManage || !has('multi_outlet') ? undefined : terminals.map((t) => pick(t, ['id', 'outletId', 'terminalCode', 'name', 'status'])),
      transfers: workspace || !canManage || !has('multi_outlet') ? undefined : transfers.map((t) => pick(t, ['id', 'transferNumber', 'sourceOutletId', 'destinationOutletId', 'status', 'lines', 'requestedBy', 'createdAt', 'updatedAt'])),
      qrCodes: workspace ? undefined : qrCodes.map((q) => pick(q, ['id', 'qrToken', 'outletId', 'outletSlug', 'qrType', 'label', 'tableId', 'tableCode', 'status', 'scanCount', 'createdAt', 'updatedAt'])),
      onlineMenuSettings: workspace ? undefined : onlineMenuSettings,
      onlineOrders: workspace ? undefined : onlineOrders,
    };
  }
}

@Controller('api/v1/sync')
export class SyncController {
  constructor(private readonly syncService: SyncHydrationService) {}

  @Get('hydrate')
  hydrate(
    @CurrentUser() user: AuthenticatedUser,
    @Query('outletId') outletId?: string,
    @Query('since') since?: string,
    @Query('profile') profile?: string,
  ) {
    return this.syncService.hydrate(user, outletId, since, profile);
  }
}

@Module({
  imports: [
    TypeOrmModule.forFeature([
      OutletEntity,
      CategoryEntity,
      MenuItemEntity,
      AreaEntity,
      TableEntity,
      IngredientEntity,
      RecipeEntity,
      SupplierEntity,
      PurchaseOrderEntity,
      CustomerEntity,
      CouponEntity,
      AccAccountEntity,
      AccJournalEntryEntity,
      AccCashDrawerSessionEntity,
      MoOrganizationEntity,
      MoBrandEntity,
      MoTerminalEntity,
      MoTransferEntity,
      QrCodeEntity,
      OnlineMenuSettingsEntity,
      OnlineOrderEntity,
    ]),
    AuthModule,
    AccountingModule,
  ],
  controllers: [SyncController],
  providers: [SyncHydrationService],
  exports: [SyncHydrationService],
})
export class SyncModule {}
