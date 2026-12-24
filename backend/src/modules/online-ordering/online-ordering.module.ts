import {Raw as ActiveHotel} from 'typeorm';
import {checkoutMode,publicChannelEnabled} from '../growth/catalog';

function availableHotel(hotel:string){
  return ActiveHotel(alias=>`${alias} = :hotel AND ${alias} IN (
    SELECT t.id FROM tenants t WHERE t.is_active AND coalesce(
      (SELECT s.entitlements FROM subscriptions s WHERE s.tenant_id=t.id),
      (SELECT free_features FROM saas_policy)) @> '["online_orders"]'::jsonb AND NOT EXISTS (
      SELECT 1 FROM subscriptions s WHERE s.tenant_id=t.id AND s.requires_payment AND
        (s.status NOT IN ('active','trial','grace') OR s.expires_at<=now() OR (s.is_test AND :live))
    ))`,{hotel,live:checkoutMode()==='live'});
}

import {BookingRefunds} from './booking-refunds';
import {BookingPolicy, checkHours, validatePolicy, readPolicy} from '../orders/booking-policy';
import {AdvancePayments, AdvanceController} from './advance-payment';
import {PaymentEntity} from '../payments/entities/payment.entity';
import { bookableTable, checkWalkIn } from '../orders/table-booking';
import { progress } from './fulfillment';
const supportsTables = (type?: string) => !['shop', 'qsr', 'food_truck', 'cloud_kitchen', 'bakery'].includes(type ?? '');
import { groupMenuOptions } from '../menu/menu-response';
import {
  BadRequestException,
  Body,
  Controller,
  ConflictException,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Optional,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import * as crypto from 'crypto';
import {
  Column,
  CreateDateColumn,
  DataSource,
  Entity,
  Index,
  In,
  Not,
  PrimaryGeneratedColumn,
  Repository,
  UpdateDateColumn,
} from 'typeorm';
import { calculateOrderTotals } from '../orders/order-math.util';
import { AccountingModule, AccountingService } from '../accounting/accounting.module';
import { AuthModule } from '../auth/auth.module';
import { AuthenticatedUser, CurrentUser, Public } from '../auth/decorators/auth.decorators';
import { OutletEntity } from '../auth/entities/outlet.entity';
import { KotEntity } from '../kot/entities/kot.entity';
import { CouponEntity } from '../growth/growth.module';
import { CategoryEntity } from '../menu/entities/category.entity';
import { ItemAddonEntity } from '../menu/entities/item-addon.entity';
import { ItemVariantEntity } from '../menu/entities/item-variant.entity';
import { MenuItemEntity } from '../menu/entities/menu-item.entity';
import { OutletPriceOverrideEntity } from '../menu/entities/outlet-price-override.entity';
import { OrderItemEntity } from '../orders/entities/order-item.entity';
import { OrderEntity } from '../orders/entities/order.entity';
import { TableEntity } from '../orders/entities/table.entity';
import { PaymentsService } from '../payments/payments.service';
import { KotService } from '../kot/kot.service';
import { RequirePermissions } from '../auth/decorators/auth.decorators';
import { PermissionKey } from '../auth/constants/permissions.constant';
import { PaymentsModule } from '../payments/payments.module';
import { RazorpayTestOrderService } from './razorpay-test-order.service';
import { TestPaymentConfirmationService } from './test-payment-confirmation.service';
import { VerifiedPaymentConfirmationService } from './verified-payment-confirmation.service';
import { KotModule } from '../kot/kot.module';

@Entity('qr_codes')
export class QrCodeEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Index({ unique: true }) @Column({ name: 'qr_token', type: 'varchar', length: 64 }) qrToken!: string;
  @Column({ name: 'outlet_slug', type: 'varchar', length: 80 }) outletSlug!: string;
  @Column({ name: 'qr_type', type: 'varchar', length: 24 }) qrType!: string;
  @Column({ type: 'varchar', length: 120 }) label!: string;
  @Column({ name: 'table_id', type: 'uuid', nullable: true }) tableId!: string | null;
  @Column({ name: 'table_code', type: 'varchar', length: 32, nullable: true }) tableCode!: string | null;
  @Column({ type: 'varchar', length: 16, default: 'active' }) status!: 'active' | 'inactive';
  @Column({ name: 'scan_count', type: 'int', default: 0 }) scanCount!: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

@Entity('online_menu_settings')
export class OnlineMenuSettingsEntity {
  @Column({name:'booking_policy',type:'jsonb',nullable:true}) bookingPolicy!: BookingPolicy|null;

  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index({ unique: true }) @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ name: 'outlet_slug', type: 'varchar', length: 80 }) outletSlug!: string;
  @Column({ name: 'display_name', type: 'varchar', length: 120 }) displayName!: string;
  @Column({ type: 'text', nullable: true }) description!: string | null;
  @Column({ name: 'brand_color', type: 'varchar', length: 16, default: '#ea580c' }) brandColor!: string;
  @Column({ name: 'location_text', type: 'varchar', length: 200, nullable: true }) locationText!: string | null;
  @Column({ name: 'contact_phone', type: 'varchar', length: 32, nullable: true }) contactPhone!: string | null;
  @Column({ name: 'opening_hours_text', type: 'varchar', length: 80, nullable: true }) openingHoursText!: string | null;
  @Column({ name: 'online_ordering_enabled', type: 'boolean', default: true }) onlineOrderingEnabled!: boolean;
  @Column({ name: 'qr_ordering_enabled', type: 'boolean', default: true }) qrOrderingEnabled!: boolean;
  @Column({ name: 'dine_in_enabled', type: 'boolean', default: true }) dineInEnabled!: boolean;
  @Column({ name: 'takeaway_enabled', type: 'boolean', default: true }) takeawayEnabled!: boolean;
  @Column({ name: 'pickup_enabled', type: 'boolean', default: true }) pickupEnabled!: boolean;
  @Column({ name: 'delivery_enabled', type: 'boolean', default: false }) deliveryEnabled!: boolean;
  @Column({ name: 'guest_checkout_enabled', type: 'boolean', default: true }) guestCheckoutEnabled!: boolean;
  @Column({ name: 'min_order_paise', type: 'int', default: 0 }) minOrderPaise!: number;
  @Column({ name: 'max_order_paise', type: 'int', default: 5000000 }) maxOrderPaise!: number;
  @Column({ name: 'estimated_prep_minutes', type: 'int', default: 20 }) estimatedPrepMinutes!: number;
  @Column({ name: 'allow_cancel_before_preparing', type: 'boolean', default: true }) allowCancelBeforePreparing!: boolean;
  @Column({ name: 'enabled_payment_methods', type: 'jsonb', default: ['cash_at_outlet', 'pay_at_pickup', 'upi', 'online_gateway'] })
  enabledPaymentMethods!: string[];
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

@Entity('online_orders')
@Index(['tenantId', 'idempotencyKey'], { unique: true })
export class OnlineOrderEntity {
  @Column({name:'slot_minutes',type:'int',default:90}) slotMinutes!: number;
  @Column({name:'payment_deadline',type:'timestamptz',nullable:true}) paymentDeadline!: Date|null;

  @Column({name:'scheduled_at', type:'timestamptz', nullable:true}) scheduledAt!: Date | null;
  @Column({name:'party_size', type:'int', nullable:true}) partySize!: number | null;
  @Column({name:'deferred_bill', type:'jsonb', nullable:true, select:false})
  deferredBill?: { order: OrderEntity; items: OrderItemEntity[] } | null;
  served?: boolean;

  @Column({ name: 'payment_mode', type: 'varchar', length: 4, default: 'live' }) paymentMode!: 'test' | 'live';
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ name: 'order_id', type: 'uuid' }) orderId!: string;
  @Column({ name: 'order_number', type: 'varchar', length: 40 }) orderNumber!: string;
  @Column({ name: 'tracking_token', type: 'varchar', length: 64 }) trackingToken!: string;
  @Column({ type: 'varchar', length: 24 }) source!: string;
  @Column({ name: 'order_type', type: 'varchar', length: 24 }) orderType!: string;
  @Column({ name: 'table_id', type: 'uuid', nullable: true }) tableId!: string | null;
  @Column({ name: 'table_code', type: 'varchar', length: 32, nullable: true }) tableCode!: string | null;
  @Column({ name: 'qr_token', type: 'varchar', length: 64, nullable: true }) qrToken!: string | null;
  @Column({ name: 'customer_id', type: 'uuid', nullable: true }) customerId!: string | null;
  @Column({ name: 'customer_name', type: 'varchar', length: 120 }) customerName!: string;
  @Column({ name: 'customer_phone', type: 'varchar', length: 32 }) customerPhone!: string;
  @Column({ name: 'customer_email', type: 'varchar', length: 120, nullable: true }) customerEmail!: string | null;
  @Column({ name: 'customer_notes', type: 'text', nullable: true }) customerNotes!: string | null;
  @Column({ name: 'delivery_address', type: 'text', nullable: true }) deliveryAddress!: string | null;
  @Column({ name: 'coupon_code', type: 'varchar', length: 40, nullable: true }) couponCode!: string | null;
  @Column({ name: 'coupon_discount_paise', type: 'int', default: 0 }) couponDiscountPaise!: number;
  @Column({ name: 'subtotal_paise', type: 'int', default: 0 }) subtotalPaise!: number;
  @Column({ name: 'discount_paise', type: 'int', default: 0 }) discountPaise!: number;
  @Column({ name: 'tax_paise', type: 'int', default: 0 }) taxPaise!: number;
  @Column({ name: 'total_paise', type: 'int', default: 0 }) totalPaise!: number;
  @Column({ name: 'payment_method', type: 'varchar', length: 32 }) paymentMethod!: string;
  @Column({ name: 'payment_status', type: 'varchar', length: 24, default: 'pending' }) paymentStatus!: string;
  @Column({ name: 'online_status', type: 'varchar', length: 24, default: 'pending' }) onlineStatus!: string;
  @Column({ name: 'items_snapshot', type: 'jsonb', default: [] }) itemsSnapshot!: any[];
  @Column({ name: 'idempotency_key', type: 'varchar', length: 120 }) idempotencyKey!: string;
  @Column({ name: 'inventory_consumed', type: 'boolean', default: false }) inventoryConsumed!: boolean;
  @Column({ name: 'accounting_posted', type: 'boolean', default: false }) accountingPosted!: boolean;
  @Column({ name: 'kot_created', type: 'boolean', default: false }) kotCreated!: boolean;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

@Entity('online_notifications')
export class OnlineNotificationEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ name: 'order_id', type: 'uuid' }) orderId!: string;
  @Column({ type: 'varchar', length: 24 }) channel!: string;
  @Column({ type: 'varchar', length: 48 }) event!: string;
  @Column({ type: 'varchar', length: 120 }) recipient!: string;
  @Column({ type: 'text' }) message!: string;
  @Column({ type: 'varchar', length: 24, default: 'queued_local' }) status!: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

function toSlug(s: string) {
  return s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'main';
}

const VALID_TRANSITIONS: Record<string, string[]> = {
  awaiting_payment: ['pending', 'payment_failed', 'cancelled'],
  payment_failed: ['awaiting_payment', 'cancelled'],
  pending: ['accepted', 'rejected', 'cancelled'],
  accepted: ['preparing', 'cancelled'],
  preparing: ['ready', 'cancelled'],
  ready: ['completed', 'cancelled'],
  completed: [],
  rejected: [],
  cancelled: [],
};

@Injectable()
export class OnlineOrderingService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly accountingService: AccountingService,
    @InjectRepository(QrCodeEntity) private readonly qrRepo: Repository<QrCodeEntity>,
    @InjectRepository(OnlineMenuSettingsEntity) private readonly settingsRepo: Repository<OnlineMenuSettingsEntity>,
    @InjectRepository(OnlineOrderEntity) private readonly onlineOrderRepo: Repository<OnlineOrderEntity>,
    @InjectRepository(OnlineNotificationEntity) private readonly notifRepo: Repository<OnlineNotificationEntity>,
    @InjectRepository(OutletEntity) private readonly outletRepo: Repository<OutletEntity>,
    @InjectRepository(CategoryEntity) private readonly catRepo: Repository<CategoryEntity>,
    @InjectRepository(MenuItemEntity) private readonly itemRepo: Repository<MenuItemEntity>,
    @InjectRepository(OutletPriceOverrideEntity) private readonly overrideRepo: Repository<OutletPriceOverrideEntity>,
    @InjectRepository(TableEntity) private readonly tableRepo: Repository<TableEntity>,
    @Optional() private readonly kitchen?: KotService,
    @Optional() private readonly payments?: PaymentsService,
  ) {}

  async ensureSettings(tenantId: string, outletId: string) {
    let s = await this.settingsRepo.findOne({ where: { tenantId, outletId } });
    if (s) return s;
    const outlet = await this.outletRepo.findOne({ where: { id: outletId, tenantId } });
    if (!outlet) throw new NotFoundException('Outlet not found');
    s = this.settingsRepo.create({
      tenantId,
      outletId,
      outletSlug: toSlug(outlet.name),
      displayName: outlet.name,
      locationText: outlet.address || null,
      contactPhone: outlet.phone || null,
    });
    await this.settingsRepo.createQueryBuilder().insert().values(s).orIgnore().execute();
    return this.settingsRepo.findOneOrFail({ where: { tenantId, outletId } });
  }

  async resolvePublicQr(qrToken: string) {
    const qr = await this.qrRepo.findOne({ where: { qrToken } });
    if (!qr) throw new NotFoundException('Invalid QR code');
    if (qr.status !== 'active') throw new BadRequestException('QR code is inactive');
    const settings = await this.ensureSettings(qr.tenantId, qr.outletId);
    if (!settings.qrOrderingEnabled || !settings.onlineOrderingEnabled) {
      throw new BadRequestException('QR ordering is disabled for this outlet');
    }
    await this.qrRepo.increment({ id: qr.id }, 'scanCount', 1);
    return {
      outletId: qr.outletId,
      qrToken: qr.qrToken,
      qrType: qr.qrType,
      outletSlug: settings.outletSlug,
      tableId: qr.tableId,
      tableCode: qr.tableCode,
    };
  }

  async resolvePublicMenu(outletSlug: string) {
    const isOutletId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(outletSlug);
    let settings: OnlineMenuSettingsEntity | undefined;
    if (isOutletId) {
      const outlet = await this.outletRepo.findOne({ where: { id: outletSlug, isActive: true } });
      if (!outlet) throw new NotFoundException('Outlet menu not found');
      settings = await this.ensureSettings(outlet.tenantId, outlet.id);
    } else {
      const matchingSettings = await this.settingsRepo.find({ where: { outletSlug: toSlug(outletSlug) }, take: 2 });
      if (matchingSettings.length > 1) throw new BadRequestException('Menu address is ambiguous. Open the menu from the restaurant administration page.');
      settings = matchingSettings[0];
    }
    if (!settings) {
      const outlets = await this.outletRepo.find({ where: { isActive: true } });
      const matched = outlets.filter((o) => toSlug(o.name) === toSlug(outletSlug) || toSlug(o.code) === toSlug(outletSlug) || o.id === outletSlug);
      if (matched.length > 1) throw new BadRequestException('Menu address is ambiguous. Open the menu from the restaurant administration page.');
      if (!matched.length) throw new NotFoundException('Outlet menu not found');
      settings = await this.ensureSettings(matched[0].tenantId, matched[0].id);
    }
    const outlet = await this.outletRepo.findOne({ where: { id: settings.outletId, tenantId: availableHotel(settings.tenantId), isActive: true } });
    if (!outlet) throw new NotFoundException('Outlet menu not found');
    if (!settings.onlineOrderingEnabled) {
      throw new BadRequestException('Online ordering is disabled');
    }

    return {settings, outlet};
  }

  async getPublicMenu(outletSlug: string) {
    const {settings,outlet} = await this.resolvePublicMenu(outletSlug);
    const [bookingsEnabled,couponsEnabled]=await Promise.all([
      publicChannelEnabled(this.dataSource,settings.tenantId,settings.outletId,'bookings'),
      publicChannelEnabled(this.dataSource,settings.tenantId,settings.outletId,'adstudio'),
    ]);
    const [gateway] = settings.enabledPaymentMethods.includes('online_gateway') ? await this.dataSource.query(
      "SELECT key_id FROM razorpay_accounts WHERE tenant_id=$1 AND outlet_id=$2 AND enabled AND last_verified_at IS NOT NULL",[settings.tenantId,settings.outletId]) : [];
    const gatewayMode = gateway?.key_id?.startsWith('rzp_live_') ? 'live' : gateway?.key_id?.startsWith('rzp_test_') ? 'test' : null;
    const [categories, items, overrides, tables] = await Promise.all([
      this.catRepo.find({
        where: { tenantId: settings.tenantId, outletId: settings.outletId, isActive: true },
        select: { id: true, name: true, sortOrder: true }, order: { sortOrder: 'ASC' },
      }),
      this.itemRepo.find({
        where: { tenantId: settings.tenantId, outletId: settings.outletId, onlineAvailable: true },
        order: { sortOrder: 'ASC', name: 'ASC' },
      }),
      this.overrideRepo.find({ where: { tenantId: settings.tenantId, outletId: settings.outletId } }),
      supportsTables(outlet.outletType) ? this.tableRepo.find({ where: { tenantId: settings.tenantId, outletId: settings.outletId } }) : [],
    ]);

    const where = { tenantId: settings.tenantId, outletId: settings.outletId };
    const [variants, addons] = await Promise.all([
      items.length ? this.dataSource.manager.find(ItemVariantEntity, {
        where, select: { id: true, itemId: true, name: true, pricePaise: true, isDefault: true },
      }) : [] as ItemVariantEntity[],
      items.length ? this.dataSource.manager.find(ItemAddonEntity, {
        where, select: { id: true, itemId: true, name: true, groupName: true, pricePaise: true, isRequired: true },
      }) : [] as ItemAddonEntity[],
    ]);
    const variantsByItem = groupMenuOptions(variants);
    const addonsByItem = groupMenuOptions(addons);
    const ovMap = new Map(overrides.map((o) => [o.itemId, o]));
    const visibleCategories = new Set(categories.map((category) => category.id));
    return {
      outlet: {
        outletId: settings.outletId,
        outletSlug: settings.outletSlug,
        displayName: settings.displayName,
        description: settings.description,
        brandColor: settings.brandColor,
        locationText: settings.locationText,
        contactPhone: settings.contactPhone,
        openingHoursText: settings.openingHoursText,
        bookingPolicy: settings.bookingPolicy, gatewayMode,bookingsEnabled,couponsEnabled,
        outletType: outlet.outletType,
        dineInEnabled: supportsTables(outlet.outletType) && settings.dineInEnabled,
        takeawayEnabled: settings.takeawayEnabled,
        pickupEnabled: settings.pickupEnabled,
        deliveryEnabled: settings.deliveryEnabled,
        minOrderPaise: settings.minOrderPaise,
        maxOrderPaise: settings.maxOrderPaise,
        estimatedPrepMinutes: settings.estimatedPrepMinutes,
        onlineOrderingEnabled: settings.onlineOrderingEnabled,
        qrOrderingEnabled: settings.qrOrderingEnabled,
        guestCheckoutEnabled: settings.guestCheckoutEnabled,
        allowCancelBeforePreparing: settings.allowCancelBeforePreparing,
        enabledPaymentMethods: settings.enabledPaymentMethods,
      },
      categories,
      items: items
        .filter((i) => visibleCategories.has(i.categoryId))
        .map((i) => {
          const ov = ovMap.get(i.id);
          return {
            id: i.id,
            categoryId: i.categoryId,
            subcategory: i.subcategory,
            variants: variantsByItem.get(i.id) ?? [],
            addons: addonsByItem.get(i.id) ?? [],
            name: i.name,
            description: i.description,
            imageUrl: i.imageUrl,
            kitchenStation: i.kitchenStation,
            dietaryType: i.dietaryType,
            basePricePaise: ov?.pricePaise ?? i.discountedPricePaise ?? i.basePricePaise,
            originalPricePaise: i.basePricePaise,
            discountedPricePaise: i.discountedPricePaise,
            prepTimeMins: i.prepTimeMins,
            isRecommended: i.isRecommended,
            gstRate: i.gstRate,
            gstMode: i.gstMode,
            isAvailable: ov?.isAvailable ?? i.isAvailable,
          };
        }),
      tables: tables.map((t) => ({ id: t.id, code: t.code, name: t.name, status: t.status, capacity: t.capacity })),
    };
  }

  private couponValue(coupon: CouponEntity | null, subtotal: number) {
    if (!coupon?.isActive || (coupon.startsAt && coupon.startsAt.getTime() > Date.now()) ||
        (coupon.expiresAt && coupon.expiresAt.getTime() < Date.now()) || coupon.usedCount >= coupon.usageLimit ||
        subtotal < coupon.minBillPaise || Object.keys(coupon.appliesTo ?? {}).some((key) => {
          const rule = coupon.appliesTo[key];
          return Array.isArray(rule) ? rule.length > 0 : Boolean(rule);
        })) {
      throw new BadRequestException('Coupon is not eligible for this order');
    }
    const amount = coupon.discountType === 'percent' ? Math.round(subtotal * coupon.discountValue / 100) : coupon.discountValue;
    return Math.max(0, Math.min(subtotal, amount, coupon.maxDiscountPaise ?? subtotal));
  }

  async previewCoupon(outletId: string, body: { code: string; subtotalPaise: number }) {
    if (typeof body?.code !== 'string' || !body.code.trim() || !Number.isSafeInteger(body.subtotalPaise) || body.subtotalPaise < 1) {
      throw new BadRequestException('Enter a valid coupon and subtotal');
    }
    const outlet = await this.outletRepo.findOneBy({ id: outletId, isActive: true });
    if (!outlet) throw new NotFoundException('Outlet not found');
    if(!await publicChannelEnabled(this.dataSource,outlet.tenantId,outletId,'online_orders') ||
       !await publicChannelEnabled(this.dataSource,outlet.tenantId,outletId,'adstudio'))throw new BadRequestException('Coupons unavailable');
    const code = body.code.trim().toUpperCase();
    const coupon = await this.dataSource.manager.findOneBy(CouponEntity, { tenantId: outlet.tenantId, outletId, code });
    return { code, discountPaise: this.couponValue(coupon, body.subtotalPaise) };
  }

  async placePublicOrder(body: {
    outletSlug: string;
    source: string;
    orderType: 'dine_in' | 'takeaway' | 'pickup' | 'delivery';
    qrToken?: string;
    tableCode?: string;
    scheduledAt?: string;
    partySize?: number;
    customerName: string;
    customerPhone: string;
    customerEmail?: string;
    customerNotes?: string;
    deliveryAddress?: string;
    paymentMethod: string;
    couponCode?: string;
    idempotencyKey?: string;
    items: Array<{ itemId: string; variantId?: string; addonIds?: string[]; quantity: number; notes?: string }>;
  }) {
    if (typeof body?.outletSlug !== 'string' || !body.outletSlug.trim()) throw new BadRequestException('Outlet is required');
    const idempotencyKey = body.idempotencyKey || crypto.randomUUID();
    const menu = await this.getPublicMenu(body.outletSlug);
    if(body.scheduledAt && body.orderType==='dine_in' && !menu.outlet.bookingsEnabled)throw new BadRequestException('Table bookings unavailable');
    if(body.couponCode && !menu.outlet.couponsEnabled)throw new BadRequestException('Coupons unavailable');
    const settings = await this.settingsRepo.findOneOrFail({ where: { outletId: menu.outlet.outletId } });

    const existing = await this.onlineOrderRepo.findOne({
      where: { tenantId: settings.tenantId, idempotencyKey },
    });
    if (existing) {
      if (existing.outletId !== settings.outletId) throw new BadRequestException('Order reference already used');
      return existing;
    }

    if (!Array.isArray(body.items) || !body.items.length || body.items.length > 250) {
      throw new BadRequestException('Order items required');
    }

    let resolvedTableId: string | null = null;
    let resolvedTableCode: string | null = body.tableCode || null;
    if (body.qrToken) {
      if (!settings.qrOrderingEnabled) throw new BadRequestException('QR ordering is disabled');
      const qr = await this.qrRepo.findOne({ where: { qrToken: body.qrToken } });
      if (!qr || qr.status !== 'active' || qr.outletId !== settings.outletId) {
        throw new BadRequestException('Invalid QR token for outlet');
      }
      if (qr.qrType === 'table_ordering') {
        if (body.orderType !== 'dine_in') throw new BadRequestException('Table QR requires dine-in');
        if (body.tableCode && qr.tableCode && body.tableCode !== qr.tableCode) {
          throw new BadRequestException('Table parameter cannot override QR-bound table');
        }
        resolvedTableId = qr.tableId;
        resolvedTableCode = qr.tableCode;
      }
    }
    if (body.partySize !== undefined && (!body.scheduledAt || body.orderType!=='dine_in')) throw new BadRequestException('Guest count requires a table booking');
    const scheduled = body.scheduledAt !== undefined ? new Date(body.scheduledAt) : null;
    const dining = body.orderType === 'dine_in';
    if (!dining && body.tableCode) throw new BadRequestException('Tables are only for dine-in');
    if (scheduled) {
      if (typeof body.scheduledAt !== 'string' || !Number.isFinite(scheduled.getTime()) ||
          scheduled.getTime() < Date.now() + Math.max(15, settings.estimatedPrepMinutes) * 60000 ||
          scheduled.getTime() > Date.now() + 90 * 86400000) {
        throw new BadRequestException('Choose a later time within the next 90 days, allowing for preparation');
      }
      if (resolvedTableId || body.tableCode) throw new BadRequestException('Use the public menu to book ahead');
      if(body.paymentMethod==='online_gateway' && (!settings.bookingPolicy?.advance || !menu.outlet.gatewayMode))
        throw new BadRequestException('Advance payment is unavailable for this outlet');
      if (dining && (!Number.isInteger(body.partySize) || !body.partySize || body.partySize < 1 || body.customerPhone?.length > 20))
        throw new BadRequestException('Enter a valid guest count and phone number');
    } else if (dining && !resolvedTableId) {
      throw new BadRequestException('Scan a valid table QR or book a future table');
    }

    if (settings.guestCheckoutEnabled === false) throw new BadRequestException('This outlet is not accepting guest orders');
    if (resolvedTableId && !menu.tables.some((table) => table.id === resolvedTableId && table.status !== 'billed')) {
      throw new BadRequestException('Table is currently unavailable');
    }
    const modes = { dine_in: menu.outlet.dineInEnabled, takeaway: settings.takeawayEnabled, pickup: settings.pickupEnabled, delivery: settings.deliveryEnabled };
    if (!Object.prototype.hasOwnProperty.call(modes, body.orderType) || !modes[body.orderType]) throw new BadRequestException('Order type unavailable');
    if (!settings.enabledPaymentMethods.includes(body.paymentMethod) ||
        !['cash_at_outlet', 'pay_at_pickup', 'online_gateway'].includes(body.paymentMethod) ||
        (body.paymentMethod === 'pay_at_pickup' && !['pickup', 'takeaway'].includes(body.orderType))) {
      throw new BadRequestException('Payment method unavailable');
    }
    if (typeof body.customerName !== 'string' || !body.customerName.trim() || body.customerName.length > 120 ||
        typeof body.customerPhone !== 'string' || !body.customerPhone.trim() || body.customerPhone.length > 32) {
      throw new BadRequestException('Check customer name and phone');
    }
    if (body.orderType === 'delivery' && !body.deliveryAddress?.trim()) throw new BadRequestException('Delivery address required');
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length > 80) throw new BadRequestException('Invalid order reference');
    const menuById = new Map(menu.items.map((m) => [m.id, m]));
    const itemSnapshots = body.items.map((line) => {
      if (!line || typeof line.itemId !== 'string') throw new BadRequestException('Invalid menu item');
      const authItem = menuById.get(line.itemId);
      if (!authItem || !authItem.isAvailable) {
        throw new BadRequestException(`Item ${line.itemId} is unavailable`);
      }
      if (!Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > 100) {
        throw new BadRequestException('Item quantity must be a whole number between 1 and 100');
      }
      const variant = authItem.variants.find((v) => v.id === line.variantId);
      if ((authItem.variants.length || line.variantId) && !variant) throw new BadRequestException('Choose a valid portion');
      const ids = line.addonIds ?? [];
      if (!Array.isArray(ids) || ids.length > authItem.addons.length) throw new BadRequestException('Invalid add-ons');
      const addons = authItem.addons.filter((a) => ids.includes(a.id));
      if (addons.length !== ids.length || authItem.addons.some((a) => a.isRequired && !addons.some((x) => x.groupName === a.groupName))) {
        throw new BadRequestException('Check required add-ons');
      }
      const unitPricePaise = (variant?.pricePaise ?? authItem.basePricePaise) + addons.reduce((sum, a) => sum + a.pricePaise, 0);
      const notes = typeof line.notes === 'string' ? line.notes.trim() : '';
      return {
        item: authItem, unitPricePaise, variantName: variant?.name, addons,
        kitchenNotes: [...addons.map((a) => '+' + a.name), notes].filter(Boolean).join(', ').slice(0, 240),
        quantity: line.quantity,
        notes,
      };
    });

    const lines = itemSnapshots.map((s) => ({
      unitPricePaise: s.unitPricePaise, quantity: s.quantity, gstRate: s.item.gstRate, gstMode: s.item.gstMode,
    }));
    const code = typeof body.couponCode === 'string' ? body.couponCode.trim().toUpperCase() : '';

    const trackingToken = `trk_${crypto.randomUUID().replace(/-/g, '')}`;

    return this.dataSource.transaction(async (manager) => {
      // Serialise order numbering and retries for this outlet.
      await manager.findOneOrFail(OutletEntity, {
        where: { id: settings.outletId, tenantId: availableHotel(settings.tenantId), isActive: true },
        lock: { mode: 'pessimistic_write' },
      });
      const retry = await manager.findOne(OnlineOrderEntity, {
        where: { tenantId: settings.tenantId, outletId: settings.outletId, idempotencyKey },
      });
      if (retry) return retry;
      const policy = await readPolicy(manager,settings.outletId);
      const slotMinutes = policy?.slotMinutes ?? 90;
      const advance = scheduled && body.paymentMethod==='online_gateway';
      if (advance && !policy?.advance) throw new BadRequestException('Advance payments disabled');
      checkHours(policy, scheduled || new Date(), dining ? slotMinutes : scheduled ? 0 : settings.estimatedPrepMinutes);
      if (scheduled && dining) {
        const assigned = await bookableTable(manager, settings, scheduled, body.partySize!, slotMinutes);
        resolvedTableId = assigned.id;
        resolvedTableCode = assigned.code;
      }
      if (resolvedTableId && !scheduled) {
        const scope = { tenantId: settings.tenantId, outletId: settings.outletId };
        const table = await manager.findOne(TableEntity, {
          where: { ...scope, id: resolvedTableId }, lock: { mode: 'pessimistic_write' },
        });
        if (!table || table.mergedIntoTableId || table.status !== 'free' || table.activeOrderId ||
            await manager.existsBy(OrderEntity, { ...scope, tableId: resolvedTableId, orderType: 'dine_in', status: Not(In(['settled', 'void'])) })) {
          throw new ConflictException('This table already has an active bill. Ask staff to add to the order.');
        }
        await checkWalkIn(manager, table);
      }
      let discount = 0;
      if (code) {
        const where = { tenantId: settings.tenantId, outletId: settings.outletId };
        const coupon = await manager.findOne(CouponEntity, { where: { ...where, code }, lock: { mode: 'pessimistic_write' } });
        discount = this.couponValue(coupon, lines.reduce((sum, line) => sum + line.unitPricePaise * line.quantity, 0));
        if (!coupon || !discount) throw new BadRequestException('Invalid discount');
        const customerPhone = body.customerPhone.trim();
        if (coupon.perCustomerLimit > 0 && await manager.countBy(OnlineOrderEntity, { ...where, couponCode: code, customerPhone }) >= coupon.perCustomerLimit) {
          throw new BadRequestException('Coupon usage limit reached');
        }
        await manager.increment(CouponEntity, { id: coupon.id }, 'usedCount', 1);
      }
      const totals = calculateOrderTotals(lines, code ? 'coupon' : 'none', discount, 0);
      if (totals.totalPaise < settings.minOrderPaise || (settings.maxOrderPaise > 0 && totals.totalPaise > settings.maxOrderPaise)) {
        throw new BadRequestException('Order total is outside the outlet limits');
      }
      const [{ next }] = await manager.query(`SELECT coalesce(max(substring(order_number from 5)::bigint),0)+1 AS next
        FROM online_orders WHERE tenant_id=$1 AND outlet_id=$2 AND order_number ~ '^ONL-[0-9]+$'`,
        [settings.tenantId,settings.outletId]);
      const orderNumber = `ONL-${String(next).padStart(5, '0')}`;
      const order = manager.create(OrderEntity, {
          id: crypto.randomUUID(),
          guestCount: dining ? body.partySize || 1 : 1,
          tenantId: settings.tenantId,
          outletId: settings.outletId,
          clientOrderId: idempotencyKey,
          orderNumber,
          orderType: body.orderType === 'dine_in' ? 'dine_in' : body.orderType === 'delivery' ? 'delivery' : 'takeout',
          tableId: resolvedTableId,
          status: 'open',
          source: body.qrToken ? 'qr_menu' : 'online_menu',
          subtotalPaise: totals.subtotalPaise,
          discountPaise: totals.discountPaise,
          discountType: code ? 'coupon' : 'none', discountValue: discount, couponCode: code || null,
          gstPaise: totals.gstPaise,
          cgstPaise: totals.cgstPaise,
          sgstPaise: totals.sgstPaise,
          roundOffPaise: totals.roundOffPaise,
          totalPaise: totals.totalPaise,
          paidPaise: 0,
        });
      if (!scheduled) await manager.save(OrderEntity, order);

      if (resolvedTableId && !scheduled) {
        await manager.update(TableEntity, { id: resolvedTableId, tenantId: settings.tenantId, outletId: settings.outletId },
          { status: 'running', activeOrderId: order.id });
      }
      const billItems = itemSnapshots.map((s, index) => manager.create(OrderItemEntity, {
            ...totals.lineBreakups[index],
            tenantId: settings.tenantId,
            outletId: settings.outletId,
            orderId: order.id,
            itemId: s.item.id,
            itemName: s.item.name,
            kitchenStation: s.item.kitchenStation || 'main',
            unitPricePaise: s.unitPricePaise,
            quantity: s.quantity,
            gstRate: s.item.gstRate,
            gstMode: s.item.gstMode,
            variantName: s.variantName ?? null,
            notes: s.kitchenNotes,
      }));
      if (!scheduled) await manager.insert(OrderItemEntity, billItems);

      const initialStatus =
        body.paymentMethod === 'cash_at_outlet' || body.paymentMethod === 'pay_at_pickup'
          ? 'pending'
          : 'awaiting_payment';

      const onlineOrder = await manager.save(
        OnlineOrderEntity,
        manager.create(OnlineOrderEntity, {
          tenantId: settings.tenantId,
          outletId: settings.outletId,
          orderId: order.id,
          orderNumber,
          trackingToken,
          slotMinutes,
          paymentDeadline:advance ? new Date(Date.now()+10*60000) : null,
          paymentMode:advance && menu.outlet.gatewayMode==='test' ? 'test' : 'live',
          scheduledAt: scheduled,
          partySize: scheduled && dining ? body.partySize : null,
          deferredBill: scheduled ? {order,items:billItems} : null,
          source: body.qrToken ? 'qr_menu' : 'online_menu',
          orderType: body.orderType,
          tableId: resolvedTableId,
          tableCode: resolvedTableCode,
          qrToken: body.qrToken ?? null,
          customerName: body.customerName.trim(),
          customerPhone: body.customerPhone.trim(),
          customerEmail: body.customerEmail ?? null,
          customerNotes: body.customerNotes ?? null,
          deliveryAddress: body.deliveryAddress ?? null,
          subtotalPaise: totals.subtotalPaise,
          discountPaise: totals.discountPaise,
          couponCode: code || null, couponDiscountPaise: discount,
          taxPaise: totals.gstPaise,
          totalPaise: totals.totalPaise,
          paymentMethod: body.paymentMethod,
          paymentStatus: 'pending',
          onlineStatus: initialStatus,
          itemsSnapshot: itemSnapshots.map((s) => ({
            itemId: s.item.id,
            itemName: s.item.name,
            quantity: s.quantity,
            unitPricePaise: s.unitPricePaise,
            lineTotalPaise: s.unitPricePaise * s.quantity,
            variantName: s.variantName,
            addons: s.addons.map(({ id, name, pricePaise }) => ({ id, name, pricePaise })),
            notes: s.notes,
          })),
          idempotencyKey,
        }),
      );

      if (scheduled && dining) {
        await manager.query(`INSERT INTO reservations(tenant_id,outlet_id,guest_name,phone,party_size,reserved_at,table_id,source,online_order_id,expected_duration_minutes,status)
          VALUES ($1,$2,$3,$4,$5,$6,$7,'online_menu',$8,$9,$10)`, [settings.tenantId,settings.outletId,
          onlineOrder.customerName,onlineOrder.customerPhone,body.partySize,scheduled,resolvedTableId,onlineOrder.id,slotMinutes,advance?'pending':'confirmed']);
      }
      await manager.save(
        OnlineNotificationEntity,
        manager.create(OnlineNotificationEntity, {
          tenantId: settings.tenantId,
          outletId: settings.outletId,
          orderId: order.id,
          channel: 'in_app',
          event: 'order.placed',
          recipient: body.customerPhone,
          message: `Order ${orderNumber} placed at ${settings.displayName}`,
          status: 'queued_local',
        }),
      );

      return onlineOrder;
    });
  }

  async trackPublicOrder(orderId: string, token: string) {
    if (!token?.trim()) throw new BadRequestException('Tracking token is required');
    const ord = await this.onlineOrderRepo.findOne({ where: { orderId } });
    if (!ord || ord.trackingToken !== token.trim()) {
      throw new NotFoundException('Invalid tracking link or token');
    }
    await progress(this.dataSource, [ord]);
    const settings = await this.settingsRepo.findOne({ where: { tenantId: ord.tenantId, outletId: ord.outletId } });
    return {
      orderId: ord.orderId,
      orderNumber: ord.orderNumber,
      outletName: settings?.displayName || '',
      estimatedPrepMinutes: settings?.estimatedPrepMinutes ?? 0,
      canCancel: Boolean(settings?.allowCancelBeforePreparing && ['accepted', 'pending'].includes(ord.onlineStatus)
        && ((['cash_at_outlet', 'pay_at_pickup'].includes(ord.paymentMethod) && ord.paymentStatus === 'pending') ||
          (ord.paymentDeadline && ord.onlineStatus==='pending' && ord.scheduledAt && ord.scheduledAt.getTime()>Date.now() && ord.paymentStatus==='confirmed'))),
      orderType: ord.orderType,
      slotMinutes: ord.slotMinutes, paymentDeadline: ord.paymentDeadline,
      scheduledAt: ord.scheduledAt, partySize: ord.partySize, served: ord.served,
      tableCode: ord.orderType === 'dine_in' ? ord.tableCode : null,
      onlineStatus: ord.onlineStatus,
      paymentMethod: ord.paymentMethod,
      paymentStatus: ord.paymentStatus,
      paymentMode: ord.paymentMode,
      items: ord.itemsSnapshot.map((item) => ({ ...item, addons: Array.isArray(item.addons) ? item.addons : [], notes: item.notes || '' })),
      subtotalPaise: ord.subtotalPaise,
      discountPaise: ord.discountPaise,
      taxPaise: ord.taxPaise,
      totalPaise: ord.totalPaise,
      createdAt: ord.createdAt,
      updatedAt: ord.updatedAt,
    };
  }

  async cancelPublicOrder(orderId: string, token: string) {
    if (typeof token !== 'string' || !token.trim()) throw new BadRequestException('Tracking token required');
    const ord = await this.onlineOrderRepo.findOne({ where: { orderId, trackingToken: token.trim() } });
    if (!ord) throw new NotFoundException('Invalid tracking link or token');
    if (ord.onlineStatus!=='cancelled') await this.changeOrderStatus(ord, ord, 'cancelled', true);
    return this.trackPublicOrder(orderId, token);
  }

  async transitionStatus(actor: AuthenticatedUser, id: string, nextStatus: string) {
    const ord = await this.onlineOrderRepo.findOne({ where: { id, tenantId: actor.tenantId } });
    if (!ord) throw new NotFoundException('Online order not found');
    return this.changeOrderStatus(actor, ord, nextStatus, false);
  }

  private async changeOrderStatus(actor: Pick<AuthenticatedUser, 'tenantId' | 'outletId'>, ord: OnlineOrderEntity, nextStatus: string, customer: boolean) {
    const id = ord.id;
    if (['online_gateway', 'upi'].includes(ord.paymentMethod) && !['confirmed', 'captured'].includes(ord.paymentStatus) && ['pending', 'accepted', 'preparing', 'ready', 'completed'].includes(nextStatus)) {
      throw new BadRequestException('Online payments require verified gateway confirmation');
    }
    await progress(this.dataSource, [ord]);
    if (ord.paymentDeadline && ['awaiting_payment','payment_failed'].includes(ord.onlineStatus))
      throw new ConflictException('This booking requires verified payment');
    const allowed = VALID_TRANSITIONS[ord.onlineStatus] || [];
    if (!allowed.includes(nextStatus)) {
      throw new BadRequestException(`Invalid transition ${ord.onlineStatus} -> ${nextStatus}`);
    }

    if (ord.outletId !== actor.outletId) throw new NotFoundException('Online order not found');
    const result = await this.dataSource.transaction(async (manager) => {
      const current = await manager.findOneOrFail(OnlineOrderEntity, {
        where: { id, tenantId: actor.tenantId, outletId: actor.outletId }, lock: { mode: 'pessimistic_write' },
      });
      if(customer && current.onlineStatus==='cancelled') return {saved:current,tickets:[]};
      if (current.scheduledAt && current.onlineStatus === 'pending') {
        if (['cancelled','rejected'].includes(nextStatus)) {
          if(current.paymentStatus==='confirmed') {
            if(!customer) throw new ConflictException('Customer cancellation required for a paid booking');
            if(!current.paymentDeadline || current.paymentMethod!=='online_gateway' ||
              (customer && current.scheduledAt.getTime()<=Date.now()))
              throw new ConflictException('Contact the outlet to cancel this booking');
            const [proof]=await manager.query(`SELECT online_id FROM booking_payments WHERE online_id=$1
              AND amount=$2 AND captured_at IS NOT NULL AND provider_payment IS NOT NULL
              AND NOT needs_review AND refund_id IS NULL AND retry_at IS NULL FOR UPDATE`,[id,current.totalPaise]);
            if(!proof) throw new ConflictException('Unable to verify advance payment');
            await manager.query('UPDATE booking_payments SET retry_at=now() WHERE online_id=$1',[id]);
            current.paymentStatus='refund_pending';
          }
          if(customer){
            const rules=await manager.findOneByOrFail(OnlineMenuSettingsEntity,{outletId:current.outletId});
            if(!rules.allowCancelBeforePreparing) throw new BadRequestException('Contact the outlet to cancel');
          }
          await manager.query("UPDATE reservations SET status='cancelled' WHERE online_order_id=$1", [current.id]);
          await manager.update(OnlineOrderEntity, { id }, {onlineStatus:nextStatus,deferredBill:null,paymentStatus:current.paymentStatus});
          current.onlineStatus = nextStatus;
          return {saved:current, tickets:[]};
        }
        const minutes = (current.scheduledAt.getTime() - Date.now()) / 60000;
        const settings = await manager.findOneByOrFail(OnlineMenuSettingsEntity, {outletId: current.outletId});
        if (minutes > (current.partySize ? 0 : Math.max(15, settings.estimatedPrepMinutes))) throw new BadRequestException('Too early to start this booking');
        if (minutes <= -current.slotMinutes) throw new BadRequestException('Booking expired. Reject it and request a new order.');
        const {deferredBill} = await manager.findOneOrFail(OnlineOrderEntity,{where:{id},select:{deferredBill:true}});
        if (!deferredBill) throw new ConflictException('Booking already processed');
        if (current.partySize) {
          const table = await manager.findOne(TableEntity,{where:{id:current.tableId!,tenantId:current.tenantId,outletId:current.outletId}, lock:{mode:'pessimistic_write'}});
          if (!table || table.status!=='free' || table.mergedIntoTableId || table.activeOrderId || table.capacity < current.partySize)
            throw new ConflictException('Booked table unavailable. Check with the host before seating.');
          const reserved = await manager.query("SELECT id FROM reservations WHERE online_order_id=$1 AND table_id=$2 AND status='confirmed' FOR UPDATE",[id,table.id]);
          if (!reserved.length) throw new ConflictException('Reservation is not confirmed');
          await manager.query("UPDATE reservations SET status='seated' WHERE online_order_id=$1",[id]);
        }
        if (current.paymentDeadline) {
          if(current.paymentStatus!=='confirmed') throw new ConflictException('Payment not confirmed');
          const [proof]=await manager.query('SELECT * FROM booking_payments WHERE online_id=$1 AND NOT needs_review AND captured_at IS NOT NULL',[current.id]);
          if(!proof || proof.amount!==current.totalPaise) throw new ConflictException('Missing captured payment');
          deferredBill.order.paymentMode=current.paymentMode;
          deferredBill.order.paidPaise=current.totalPaise;
          deferredBill.order.status='kot_sent';
          await manager.insert(OrderEntity,deferredBill.order);
          await manager.insert(PaymentEntity,{
            tenantId:current.tenantId,outletId:current.outletId,orderId:current.orderId,
            paymentMode:current.paymentMode,provider:current.paymentMode==='test'?'razorpay_test':'razorpay',
            method: ['upi','wallet','card'].includes(proof.method)?proof.method:'online_gateway',
            amountPaise:proof.amount,status:'captured',providerRef:proof.provider_payment,
            metadata:{gatewayMethod:proof.method},idempotencyKey:'advance:'+current.id,
          });
        } else await manager.insert(OrderEntity,deferredBill.order);
        await manager.insert(OrderItemEntity,deferredBill.items);
        if (current.tableId) await manager.update(TableEntity,{id:current.tableId},{activeOrderId:current.orderId,status:'running'});
        await manager.update(OnlineOrderEntity,{id},{deferredBill:null});
      }
      await progress(manager, [current]);
      if (customer) {
        const settings = await manager.findOneBy(OnlineMenuSettingsEntity, { tenantId: current.tenantId, outletId: current.outletId });
        if (!settings?.allowCancelBeforePreparing || !['pending', 'accepted'].includes(current.onlineStatus) ||
            current.paymentStatus !== 'pending' || !['cash_at_outlet', 'pay_at_pickup'].includes(current.paymentMethod)) {
          throw new BadRequestException('This order cannot be cancelled online. Contact the outlet.');
        }
      }
      if (current.onlineStatus !== ord.onlineStatus) throw new BadRequestException('Order changed. Refresh the queue.');
      const where = { id: current.orderId, tenantId: actor.tenantId, outletId: current.outletId };
      const bill = await manager.findOneOrFail(OrderEntity, { where, lock: { mode: 'pessimistic_write' } });
      const paid = bill.paidPaise >= bill.totalPaise;
      const tickets: KotEntity[] = [];
      const mayDispatch = (nextStatus === 'accepted' || nextStatus === 'preparing') && !current.kotCreated;
      const outlet = mayDispatch ? await manager.findOneOrFail(OutletEntity, {
        where: { id: current.outletId, tenantId: actor.tenantId }, select: { outletType: true },
      }) : null;
      if (mayDispatch && outlet?.outletType !== 'shop') {
        if (!this.kitchen) throw new BadRequestException('Kitchen is unavailable');
        const items = await manager.find(OrderItemEntity, { where: { tenantId: actor.tenantId, orderId: bill.id, isVoided: false } });
        tickets.push(...await this.kitchen.saveOrderKots(manager, actor.tenantId, current.outletId, bill.id, items, bill.paymentMode));
        for (const item of items) item.kotSentQty = item.quantity;
        await manager.save(OrderItemEntity, items);
        current.kotCreated = true;
        if (!paid || bill.status === 'open') await manager.update(OrderEntity, where, { status: 'kot_sent' });
      }
      if (nextStatus === 'ready' && current.kotCreated) {
        throw new BadRequestException('Mark all kitchen tickets ready in Kitchen Display');
      }
      if (nextStatus === 'completed') {
        if (current.kotCreated && !current.served) throw new BadRequestException('Mark the tickets served in Kitchen Display first');
        if (!paid) throw new BadRequestException('Collect the balance before completing this order');
        await manager.update(OrderEntity, where, { status: 'settled' });
      }
      if (nextStatus === 'cancelled' || nextStatus === 'rejected') {
        if (bill.paidPaise > 0) throw new BadRequestException('Handle the payment before cancelling a paid order');
        if (current.kotCreated && this.kitchen) {
          const items = await manager.find(OrderItemEntity, { where: { tenantId: actor.tenantId, orderId: bill.id, isVoided: false } });
          for (const item of items) {
            if (item.kotSentQty > 0) tickets.push(await this.kitchen.saveVoidKot(manager, actor.tenantId, current.outletId, bill.id, item, bill.paymentMode));
          }
        }
        await manager.update(OrderEntity, where, { status: 'void' });
      }
      if (bill.tableId && ['completed', 'cancelled', 'rejected'].includes(nextStatus)) {
        await manager.update(TableEntity, {
          id: bill.tableId, tenantId: actor.tenantId, outletId: current.outletId, activeOrderId: bill.id,
        }, { status: 'free', activeOrderId: null });
      }
      if (current.partySize && ['completed','cancelled','rejected'].includes(nextStatus))
        await manager.query('UPDATE reservations SET status=$2 WHERE online_order_id=$1',[id,nextStatus==='completed'?'completed':'cancelled']);
      current.onlineStatus = nextStatus;
      const saved = await manager.save(OnlineOrderEntity, current);
      await progress(manager, [saved]);
      return { saved, tickets };
    });
    for (const ticket of result.tickets) await this.kitchen!.publishKot(ticket, ord.orderNumber, ord.tableCode);
    return result.saved;
  }

  async confirmPayment(actor: AuthenticatedUser, id: string) {
    const ord = await this.onlineOrderRepo.findOne({ where: { id, tenantId: actor.tenantId } });
    if (!ord) throw new NotFoundException('Online order not found');
    if (!['cash_at_outlet', 'pay_at_pickup'].includes(ord.paymentMethod)) {
      throw new BadRequestException('Online payments require verified gateway confirmation');
    }
    if (['cancelled', 'rejected'].includes(ord.onlineStatus)) {
      throw new BadRequestException('Cannot collect payment for a cancelled order');
    }
    if (ord.outletId !== actor.outletId || !this.payments) throw new NotFoundException('Online order not found');
    if (ord.scheduledAt && ord.onlineStatus === 'pending') throw new BadRequestException('Start the booking before collecting payment');
    await progress(this.dataSource,[ord]);
    if (ord.paymentStatus === 'confirmed' && ord.served) return ord;
    if (ord.paymentStatus === 'confirmed' && ord.accountingPosted) return ord;
    await this.payments.collectCashDue(actor, {
      orderId: ord.orderId, amountPaise: ord.totalPaise, tenderedPaise: ord.totalPaise,
      idempotencyKey: `online-cash:${ord.orderId}`,
    });
    ord.paymentStatus = 'confirmed';
    if (ord.onlineStatus === 'awaiting_payment') {
      ord.onlineStatus = 'pending';
    }
    if (!ord.accountingPosted) {
      const revenue = Math.max(0, ord.totalPaise - ord.taxPaise);
      const halfTax = Math.floor(ord.taxPaise / 2);
      const otherTax = ord.taxPaise - halfTax;
      const drCode = '1002';
      const lines: Array<{ accountCode: string; debitPaise: number; creditPaise: number; memo: string }> = [
        { accountCode: drCode, debitPaise: ord.totalPaise, creditPaise: 0, memo: 'Online order payment' },
      ];
      if (revenue > 0) lines.push({ accountCode: '4001', debitPaise: 0, creditPaise: revenue, memo: 'F&B revenue' });
      if (halfTax > 0) lines.push({ accountCode: '2201', debitPaise: 0, creditPaise: halfTax, memo: 'CGST' });
      if (otherTax > 0) lines.push({ accountCode: '2202', debitPaise: 0, creditPaise: otherTax, memo: 'SGST' });
      await this.accountingService.postJournal(actor, {
        outletId: ord.outletId,
        idempotencyKey: `online-sale:${ord.orderId}`,
        sourceType: 'online_order',
        sourceId: ord.orderId,
        description: `Online Order ${ord.orderNumber}`,
        lines,
      });
      ord.accountingPosted = true;
    }
    // Do not overwrite a status advanced by another counter while posting the payment.
    await this.onlineOrderRepo.update({ id: ord.id, tenantId: actor.tenantId }, {
      paymentStatus: ord.paymentStatus, accountingPosted: ord.accountingPosted,
    });
    await progress(this.dataSource,[ord]);
    return ord;
  }

  async createQr(
    actor: AuthenticatedUser,
    body: { outletId?: string; qrType: string; label: string; tableCode?: string; tableId?: string },
  ) {
    const outletId = body.outletId || actor.outletId;
    if (outletId !== actor.outletId) throw new BadRequestException('Select the outlet first');
    if (!['outlet_menu', 'table_ordering', 'takeaway', 'pickup', 'campaign'].includes(body.qrType)) {
      throw new BadRequestException('Select a valid QR type');
    }
    if (!body.label?.trim() || body.label.length > 120) throw new BadRequestException('Check the QR label');
    const settings = await this.ensureSettings(actor.tenantId, outletId);
    let table: TableEntity | null = null;
    if (body.qrType === 'table_ordering') {
      if (!body.tableId) throw new BadRequestException('Select a table');
      const outlet = await this.outletRepo.findOne({ where: { id: outletId, tenantId: actor.tenantId } });
      if (!supportsTables(outlet?.outletType)) throw new BadRequestException('Table ordering is disabled for this business type');
      table = await this.tableRepo.findOne({ where: { id: body.tableId, tenantId: actor.tenantId, outletId } });
      if (!table) throw new BadRequestException('Table not found at this outlet');
    }
    const qrToken = `qr_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
    return this.qrRepo.save(
      this.qrRepo.create({
        tenantId: actor.tenantId,
        outletId,
        qrToken,
        outletSlug: settings.outletSlug,
        qrType: body.qrType,
        label: body.label,
        tableId: table?.id ?? null,
        tableCode: table?.code ?? null,
        status: 'active',
      }),
    );
  }

  async createTableQrs(actor: AuthenticatedUser) {
    const { tenantId, outletId } = actor;
    const settings = await this.ensureSettings(tenantId, outletId);
    return this.dataSource.transaction(async (manager) => {
      const outlet = await manager.findOneOrFail(OutletEntity, {
        where: { id: outletId, tenantId }, lock: { mode: 'pessimistic_write' },
      });
      if (!supportsTables(outlet?.outletType)) throw new BadRequestException('Table ordering is disabled for this business type');
      const tables = await manager.find(TableEntity, { where: { tenantId, outletId } });
      const existing = await manager.find(QrCodeEntity, {
        where: { tenantId, outletId, qrType: 'table_ordering', status: 'active' },
      });
      const covered = new Set(existing.map((qr) => qr.tableId));
      const missing = tables.filter((table) => !covered.has(table.id)).map((table) =>
        manager.create(QrCodeEntity, {
          tenantId, outletId, qrType: 'table_ordering', outletSlug: settings.outletSlug,
          qrToken: 'qr_' + crypto.randomUUID().replace(/-/g, ''),
          tableId: table.id, tableCode: table.code, label: table.name || table.code, status: 'active',
        }),
      );
      if (missing.length) await manager.insert(QrCodeEntity, missing);
      return { count: tables.length, created: missing.length };
    });
  }

  async updateQr(actor: AuthenticatedUser, id: string, body: { status?: string; regenerate?: boolean }) {
    const current = await this.qrRepo.findOne({ where: { id, tenantId: actor.tenantId, outletId: actor.outletId } });
    if (!current) throw new NotFoundException('QR code not found');
    if (body.regenerate === true) {
      current.qrToken = 'qr_' + crypto.randomUUID().replace(/-/g, '');
      current.scanCount = 0;
    } else if (body.status === 'active' || body.status === 'inactive') {
      current.status = body.status;
    } else throw new BadRequestException('Select a QR action');
    return this.qrRepo.save(current);
  }

  listQrCodes(tenantId: string, outletId: string) {
    return this.qrRepo.find({ where: { tenantId, outletId }, order: { createdAt: 'DESC' } });
  }

  async listOnlineOrders(tenantId: string, outletId?: string, queue = false) {
    const orders = await this.onlineOrderRepo.find({
      select: queue ? [
        'id','tenantId','orderId','orderNumber','trackingToken','source','orderType','tableCode',
        'customerName','customerPhone','customerNotes','deliveryAddress','totalPaise','paymentMethod',
        'paymentStatus','paymentMode','onlineStatus','itemsSnapshot','idempotencyKey','kotCreated',
        'createdAt','slotMinutes','paymentDeadline','scheduledAt','partySize',
      ] : undefined,
      where: outletId ? { tenantId, outletId } : { tenantId },
      order: { createdAt: 'DESC' },
    });
    if (!orders.length) return [];
    await progress(this.dataSource, orders);
    const testIds = orders.filter(o => o.paymentMode === 'test').map(o => o.id);
    const evidence = testIds.length ? await this.dataSource.query(
      'SELECT online_order_id FROM razorpay_test_payment_evidence WHERE tenant_id = $1 AND online_order_id = ANY($2::uuid[])',
      [tenantId, testIds],
    ) : [];
    const verified = new Set(evidence.map((item: { online_order_id: string }) => item.online_order_id));
    return orders.map(order => {
      const testPaymentVerified = order.paymentMode === 'test' && verified.has(order.id);
      if (!queue) return {...order, testPaymentVerified};
      const {tenantId: _tenant,itemsSnapshot,...fields} = order;
      return {...fields, testPaymentVerified, itemsSnapshot: (itemsSnapshot ?? []).map(
        ({lineId, quantity, itemName, variantName, addons, notes, lineTotalPaise}) => ({
          lineId, quantity, itemName, variantName, notes, lineTotalPaise,
          addons: Array.isArray(addons) ? addons.map(({name}) => ({name})) : [],
        }))};
    });
  }
}

@Controller('api/v1')
export class OnlineOrderingController {
  constructor(private readonly service: OnlineOrderingService, private readonly testOrders: RazorpayTestOrderService) {}

  @Public()
  @Post('public/orders/:orderId/razorpay-test')
  createTestPayment(@Param('orderId') orderId: string, @Body('token') token: string) {
    return this.testOrders.create(orderId, token);
  }

  @Public()
  @Post('public/orders/:orderId/razorpay-test/verify')
  verifyTestPayment(@Param('orderId') orderId: string, @Body() body: { token: string; paymentId: string; signature: string; evidenceOnly?: boolean }) {
    return this.testOrders.verify(orderId, body?.token, body?.paymentId, body?.signature, body?.evidenceOnly === true);
  }

  @Public()
  @Get('public/qr/:qrToken')
  resolveQr(@Param('qrToken') qrToken: string) {
    return this.service.resolvePublicQr(qrToken);
  }

  @Public()
  @Get('public/menu/:outletSlug')
  publicMenu(@Param('outletSlug') outletSlug: string) {
    return this.service.getPublicMenu(outletSlug);
  }

  @Public()
  @Post('public/menu/:outletId/coupon')
  previewCoupon(@Param('outletId', ParseUUIDPipe) outletId: string, @Body() body: { code: string; subtotalPaise: number }) {
    return this.service.previewCoupon(outletId, body);
  }

  @Public()
  @Post('public/orders')
  async placePublicOrder(@Body() body: any) {
    const { orderId, orderNumber, trackingToken, onlineStatus, paymentStatus, totalPaise } = await this.service.placePublicOrder(body);
    return { orderId, orderNumber, trackingToken, onlineStatus, paymentStatus, totalPaise };
  }

  @Public()
  @Get('public/orders/:orderId')
  trackPublicOrder(@Param('orderId') orderId: string, @Query('token') token: string) {
    return this.service.trackPublicOrder(orderId, token);
  }

  @Public()
  @Post('public/orders/:orderId/cancel')
  cancelPublicOrder(@Param('orderId') orderId: string, @Body('token') token: string) {
    return this.service.cancelPublicOrder(orderId, token);
  }

  @Get('online-orders')
  listOnlineOrders(@CurrentUser() user: AuthenticatedUser, @Query('outletId') outletId?: string, @Query('view') view?:string) {
    if (outletId && outletId !== user.outletId) throw new BadRequestException('Select the outlet first');
    return this.service.listOnlineOrders(user.tenantId, user.outletId, view==='queue');
  }

  @Post('online-orders/:id/status')
  transitionStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body('status') status: string,
  ) {
    return this.service.transitionStatus(user, id, status);
  }

  @Post('online-orders/:id/confirm-payment')
  @RequirePermissions(PermissionKey.SETTLE_BILL)
  confirmPayment(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.service.confirmPayment(user, id);
  }

  @Get('qr-codes')
  listQr(@CurrentUser() user: AuthenticatedUser, @Query('outletId') outletId?: string) {
    if (outletId && outletId !== user.outletId) throw new BadRequestException('Select the outlet first');
    return this.service.listQrCodes(user.tenantId, user.outletId);
  }

  @Post('qr-codes/tables')
  @RequirePermissions(PermissionKey.EDIT_MENU)
  createTableQrs(@CurrentUser() user: AuthenticatedUser) {
    return this.service.createTableQrs(user);
  }

  @Patch('qr-codes/:id')
  @RequirePermissions(PermissionKey.EDIT_MENU)
  updateQr(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() body: { status?: string; regenerate?: boolean }) {
    return this.service.updateQr(user, id, body);
  }

  @Post('qr-codes')
  @RequirePermissions(PermissionKey.EDIT_MENU)
  createQr(@CurrentUser() user: AuthenticatedUser, @Body() body: any) {
    return this.service.createQr(user, body);
  }

  @Get('online-menu/settings')
  getSettings(@CurrentUser() user: AuthenticatedUser, @Query('outletId') outletId?: string) {
    if (outletId && outletId !== user.outletId) throw new BadRequestException('Select the outlet first');
    return this.service.ensureSettings(user.tenantId, user.outletId);
  }

  @Patch('online-menu/settings')
  @RequirePermissions(PermissionKey.EDIT_MENU)
  async updateSettings(@CurrentUser() user: AuthenticatedUser, @Body() body: any, @Query('view') view?:string) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Invalid settings');
    if (body.outletId && body.outletId !== user.outletId) throw new BadRequestException('Select the outlet first');
    if (body.outletSlug !== undefined) {
      if (typeof body.outletSlug !== 'string' || !/^[a-z0-9-]{1,80}$/i.test(body.outletSlug)) throw new BadRequestException('Use letters, numbers and hyphens for the menu address');
      body.outletSlug = toSlug(body.outletSlug);
    }
    const current = await this.service.ensureSettings(user.tenantId, user.outletId);
    if (body.bookingPolicy!==undefined) current.bookingPolicy=validatePolicy(body.bookingPolicy);
    if(body.estimatedPrepMinutes!==undefined && (!Number.isInteger(body.estimatedPrepMinutes)||body.estimatedPrepMinutes<0||body.estimatedPrepMinutes>1440))
      throw new BadRequestException('Invalid preparation time');
    const allowed = [
      'outletSlug', 'displayName', 'description', 'brandColor', 'locationText', 'contactPhone',
      'openingHoursText', 'onlineOrderingEnabled', 'qrOrderingEnabled', 'dineInEnabled',
      'takeawayEnabled', 'pickupEnabled', 'deliveryEnabled', 'guestCheckoutEnabled',
      'minOrderPaise', 'maxOrderPaise', 'estimatedPrepMinutes', 'allowCancelBeforePreparing',
      'enabledPaymentMethods',
    ] as const;
    for (const key of allowed) if (Object.prototype.hasOwnProperty.call(body, key)) (current as any)[key] = body[key];
    const saved = await this.service['settingsRepo'].save(current);
    if (view === 'publish') {
      const {outlet} = await this.service.resolvePublicMenu(saved.outletSlug);
      if (outlet.id !== user.outletId) throw new BadRequestException('Check the outlet menu address');
      return {outletSlug:saved.outletSlug};
    }
    return saved;
  }
}

@Module({
  imports: [
    TypeOrmModule.forFeature([
      QrCodeEntity,
      OnlineMenuSettingsEntity,
      OnlineOrderEntity,
      OnlineNotificationEntity,
      OutletEntity,
      CategoryEntity,
      MenuItemEntity,
      OutletPriceOverrideEntity,
      TableEntity,
    ]),
    AuthModule,
    AccountingModule,
    PaymentsModule,
    KotModule,
  ],
  controllers: [OnlineOrderingController, AdvanceController],
  providers: [BookingRefunds, AdvancePayments, OnlineOrderingService, RazorpayTestOrderService, TestPaymentConfirmationService, VerifiedPaymentConfirmationService],
  exports: [OnlineOrderingService, VerifiedPaymentConfirmationService],
})
export class OnlineOrderingModule {}
