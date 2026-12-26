import {converse} from './conversation';
import {askHotelAi, analyzeHotelDocument} from './hotel-ai-engine';
import {
  AI_HISTORY_NOTICE,
  AI_HISTORY_RETENTION_DAYS,
  deleteAiConversation,
  getAiConversation,
  listAiConversations,
  recordConfirmedOrderInHistory,
  runAiHistoryMaintenance,
  saveAiTurn,
} from './ai-history';
import {confirmOrderDraft, ConfirmOrderDraftInput} from './confirm-order-draft';
import {scanDocument} from './scan';
import {FileInterceptor} from '@nestjs/platform-express';
import {UploadedFile,UseInterceptors} from '@nestjs/common';
import {withLocalAssistant} from '../auth/constants/feature-access';
import {WaitlistEntity,ReservationEntity} from '../channels/channels.module';
export {WaitlistEntity,ReservationEntity};
import {billingProfile,recordPayment} from './subscription-tax';
import {billingHistory,invoiceDetails} from './billing-history';
import { Renewals } from './renewal';
import { SwiggyBridge, SwiggyController } from './swiggy-bridge';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Injectable,
  Module,
  Param,
  Patch,
  Post,
  Query, Req, Headers,
} from '@nestjs/common';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  DataSource,
  Repository,
  UpdateDateColumn,
} from 'typeorm';
import { assertPaise } from '../../common/money.util';
import { AuthModule } from '../auth/auth.module';
import { AuthenticatedUser, CurrentUser, RequirePermissions, Public } from '../auth/decorators/auth.decorators';
import { PermissionKey } from '../auth/constants/permissions.constant';
import { TenantEntity } from '../auth/entities/tenant.entity';
import { OrderEntity } from '../orders/entities/order.entity';
import { TableEntity } from '../orders/entities/table.entity';
import { MenuItemEntity } from '../menu/entities/menu-item.entity';
import { OrdersModule } from '../orders/orders.module';
import { OrdersService } from '../orders/orders.service';
import { OrderPending, RazorpayClient, verifyRazorpayWebhook } from '../payments/razorpay.client';
import * as crypto from 'crypto';
import { ServiceUnavailableException } from '@nestjs/common';

import {PLAN_ENTITLEMENTS,PlanCode,blocked,checkoutMode} from './catalog';
export {PLAN_ENTITLEMENTS,PlanCode} from './catalog';

@Entity('coupons')
@Index(['tenantId', 'code'], { unique: true })
export class CouponEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ type: 'varchar', length: 40 }) code!: string;
  @Column({ name: 'discount_type', type: 'varchar', length: 16 }) discountType!: 'percent' | 'flat';
  @Column({ name: 'discount_value', type: 'int' }) discountValue!: number;
  @Column({ name: 'min_bill_paise', type: 'int', default: 0 }) minBillPaise!: number;
  @Column({ name: 'usage_limit', type: 'int', default: 100 }) usageLimit!: number;
  @Column({ name: 'used_count', type: 'int', default: 0 }) usedCount!: number;
  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true }) expiresAt!: Date | null;
  @Column({ name: 'is_active', type: 'boolean', default: true }) isActive!: boolean;
  @Column({ name: 'max_discount_paise', type: 'int', nullable: true }) maxDiscountPaise!: number | null;
  @Column({ name: 'starts_at', type: 'timestamptz', nullable: true }) startsAt!: Date | null;
  @Column({ name: 'per_customer_limit', type: 'int', default: 1 }) perCustomerLimit!: number;
  @Column({ name: 'applies_to', type: 'jsonb', default: {} }) appliesTo!: Record<string, unknown>;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('campaigns')
export class CampaignEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ type: 'varchar', length: 140 }) name!: string;
  @Column({ type: 'varchar', length: 24 }) channel!: 'whatsapp' | 'email' | 'sms';
  @Column({ type: 'varchar', length: 40 }) segment!: string;
  @Column({ name: 'message_text', type: 'text' }) messageText!: string;
  @Column({ type: 'varchar', length: 24, default: 'draft' }) status!: 'draft' | 'scheduled' | 'sent';
  @Column({ name: 'sent_count', type: 'int', default: 0 }) sentCount!: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('ai_logs')
export class AiLogEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ name: 'user_id', type: 'uuid', nullable: true }) userId!: string | null;
  @Column({ type: 'varchar', length: 48 }) feature!: string;
  @Column({ type: 'text' }) prompt!: string;
  @Column({ type: 'text' }) response!: string;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
}

@Entity('subscriptions')
export class SubscriptionEntity {
  @Column({ name: 'is_test', default: false }) isTest!: boolean;
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid', unique: true }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({name:'requires_payment',default:false}) requiresPayment!:boolean;
  @Column({ name: 'plan_code', type: 'varchar', length: 24, default: 'free' }) planCode!: PlanCode;
  @Column({ type: 'varchar', length: 24, default: 'trial' }) status!: 'pending' | 'trial' | 'active' | 'grace' | 'cancelled';
  @Column({ type: 'jsonb', default: [] }) entitlements!: string[];
  @Column({ name: 'renews_at', type: 'timestamptz', nullable: true }) renewsAt!: Date | null;
  @Column({ name: 'billing_cycle', type: 'varchar', length: 12, default: 'monthly' }) billingCycle!: 'monthly' | 'yearly';
  @Column({ name: 'starts_at', type: 'timestamptz' }) startsAt!: Date;
  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true }) expiresAt!: Date | null;
  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true }) cancelledAt!: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

@Entity('aggregator_orders')
export class AggregatorOrderEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index() @Column({ name: 'tenant_id', type: 'uuid' }) tenantId!: string;
  @Index() @Column({ name: 'outlet_id', type: 'uuid' }) outletId!: string;
  @Column({ type: 'varchar' }) provider!: 'swiggy' | 'zomato' | 'sandbox';
  @Column({ name: 'external_order_id', type: 'varchar' }) externalOrderId!: string;
  @Column({ type: 'varchar', default: 'new' }) status!: string;
  @Column({ name: 'raw_payload', type: 'jsonb', default: {} }) rawPayload!: Record<string, unknown>;
  @Column({ name: 'unmapped_items', type: 'jsonb', default: [] }) unmappedItems!: unknown[];
  @Column({ name: 'internal_order_id', type: 'uuid', nullable: true }) internalOrderId!: string | null;
  @Column({ name: 'customer_name', type: 'varchar', nullable: true }) customerName!: string | null;
  @Column({ name: 'customer_phone', type: 'varchar', nullable: true }) customerPhone!: string | null;
  @Column({ type: 'jsonb', default: [] }) items!: Array<{ itemId: string; quantity: number }>;
  @Column({ name: 'total_paise', type: 'int', default: 0 }) totalPaise!: number;
  @Column({ name: 'payment_status', type: 'varchar', default: 'pending' }) paymentStatus!: string;
  @Column({ name: 'estimated_prep_minutes', type: 'int', nullable: true }) estimatedPrepMinutes!: number | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
}

@Injectable()
export class GrowthService {
  constructor(
    @InjectRepository(CouponEntity) private readonly couponRepo: Repository<CouponEntity>,
    @InjectRepository(CampaignEntity) private readonly campaignRepo: Repository<CampaignEntity>,
    @InjectRepository(AiLogEntity) private readonly aiLogRepo: Repository<AiLogEntity>,
    @InjectRepository(SubscriptionEntity) private readonly subRepo: Repository<SubscriptionEntity>,
    @InjectRepository(OrderEntity) private readonly orderRepo: Repository<OrderEntity>,
    @InjectRepository(TenantEntity) private readonly tenantRepo: Repository<TenantEntity>,
    @InjectRepository(WaitlistEntity) private readonly waitlistRepo: Repository<WaitlistEntity> = undefined as any,
    @InjectRepository(ReservationEntity) private readonly reservationRepo: Repository<ReservationEntity> = undefined as any,
    @InjectRepository(AggregatorOrderEntity) private readonly aggregatorRepo: Repository<AggregatorOrderEntity> = undefined as any,
    @InjectRepository(TableEntity) private readonly tableRepo: Repository<TableEntity> = undefined as any,
    @InjectRepository(MenuItemEntity) private readonly menuRepo: Repository<MenuItemEntity> = undefined as any,
    private readonly ordersService: OrdersService = undefined as any,
  ) {}

  async createCoupon(
    actor: AuthenticatedUser,
    body: { code: string; discountType: 'percent' | 'flat'; discountValue: number; minBillPaise?: number; usageLimit?: number },
  ) {
    if (typeof body.code !== 'string' || !body.code.trim() || !['percent', 'flat'].includes(body.discountType) ||
        !Number.isInteger(body.discountValue) || body.discountValue < 1 ||
        (body.discountType === 'percent' && body.discountValue > 100)) throw new BadRequestException('Invalid coupon code or discount');
    if (await this.couponRepo.existsBy({ tenantId: actor.tenantId, code: body.code.trim().toUpperCase() })) {
      throw new BadRequestException('Coupon code already exists');
    }
    assertPaise(body.minBillPaise ?? 0, 'minBillPaise');
    return this.couponRepo.save(
      this.couponRepo.create({
        tenantId: actor.tenantId,
        outletId: actor.outletId,
        code: body.code.trim().toUpperCase(),
        discountType: body.discountType,
        discountValue: body.discountValue,
        minBillPaise: body.minBillPaise ?? 0,
        usageLimit: body.usageLimit ?? 100,
      }),
    );
  }

  async listCoupons(tenantId: string) {
    return this.couponRepo.find({ where: { tenantId }, order: { createdAt: 'DESC' } });
  }

  async simulateAggregator(actor: AuthenticatedUser, provider: 'swiggy' | 'zomato') {
    const menu = await this.menuRepo.find({ where: { tenantId: actor.tenantId, outletId: actor.outletId }, take: 2 });
    if (!menu.length) throw new BadRequestException('Add at least one menu item before simulating an online order');
    const externalOrderId = `SANDBOX-${provider.toUpperCase()}-${Date.now()}`;
    const lines = menu.map((item) => ({ itemId: item.id, quantity: 1, unitPricePaise: item.basePricePaise }));
    const totalPaise = lines.reduce((n, line) => n + line.unitPricePaise * line.quantity, 0);
    return this.aggregatorRepo.save(this.aggregatorRepo.create({ tenantId: actor.tenantId, outletId: actor.outletId, provider, externalOrderId, status: 'new', rawPayload: { mode: 'sandbox', label: 'Simulated order — not received from the platform' }, unmappedItems: [], items: lines, totalPaise, paymentStatus: 'paid', estimatedPrepMinutes: 20, customerName: 'Sandbox Customer', customerPhone: '9999999999' }));
  }

  async acceptAggregator(actor: AuthenticatedUser, id: string) {
    const online = await this.aggregatorRepo.findOne({ where: { id, tenantId: actor.tenantId, outletId: actor.outletId } });
    if (!online) throw new BadRequestException('Online order not found');
    if (online.internalOrderId) return { onlineOrder: online, deduplicated: true };
    if (online.status !== 'new') throw new BadRequestException('Only new online orders can be accepted');
    if (online.rawPayload?.mode !== 'sandbox') throw new BadRequestException('Live partner integration is not configured');
    const created = await this.ordersService.createOrSyncOrder(actor, { clientOrderId: `aggregator:${online.provider}:${online.externalOrderId}`, orderType: 'delivery', items: online.items }, 'test');
    if (created.order.status === 'open') await this.ordersService.sendKot(actor, created.order.id);
    online.internalOrderId = created.order.id; online.status = 'accepted';
    return { onlineOrder: await this.aggregatorRepo.save(online), order: created.order };
  }

  async listAggregator(actor: AuthenticatedUser) {
    return this.aggregatorRepo.find({ where: { tenantId: actor.tenantId, outletId: actor.outletId }, order: { createdAt: 'DESC' }, take: 100 });
  }

  async updateAggregator(actor: AuthenticatedUser, id: string, status: string) {
    const order = await this.aggregatorRepo.findOne({ where: { id, tenantId: actor.tenantId, outletId: actor.outletId } });
    if (!order) throw new BadRequestException('Online order not found');
    if (order.rawPayload?.mode !== 'sandbox') throw new BadRequestException('Live partner integration is not configured');
    const transitions: Record<string, string[]> = { new: ['rejected', 'cancelled'], accepted: ['preparing', 'cancelled'], preparing: ['ready', 'cancelled'], ready: ['picked_up'], picked_up: ['delivered'] };
    if (!transitions[order.status]?.includes(status)) throw new BadRequestException('Invalid online order status transition');
    order.status = status;
    return this.aggregatorRepo.save(order);
  }

  async dashboard(actor: AuthenticatedUser, from?: string, to?: string) {
    const start = from && !Number.isNaN(Date.parse(from)) ? new Date(from) : new Date(new Date().setHours(0, 0, 0, 0));
    const end = to && !Number.isNaN(Date.parse(to)) ? new Date(to) : new Date();
    const has=(key:string)=>!actor.features || actor.features.includes(key);
    const guests=has('bookings') && actor.permissions.includes(PermissionKey.MANAGE_BOOKINGS);
    const online = !has('aggregators') || !actor.permissions.includes(PermissionKey.CREATE_ORDER) ? [] : await this.aggregatorRepo.createQueryBuilder('o').where('o.tenant_id = :tenantId AND o.outlet_id = :outletId AND o.created_at >= :start AND o.created_at <= :end', { tenantId: actor.tenantId, outletId: actor.outletId, start, end }).getMany();
    const [activeCoupons, waiting, reservations, subscription] = await Promise.all([
      !has('adstudio') ? 0 : this.couponRepo.count({ where: { tenantId: actor.tenantId, outletId: actor.outletId, isActive: true } }),
      !guests ? 0 : this.waitlistRepo.count({ where: { tenantId: actor.tenantId, outletId: actor.outletId, status: 'waiting' } }),
      !guests ? [] as ReservationEntity[] : this.reservationRepo.find({ where: { tenantId: actor.tenantId, outletId: actor.outletId }, order: { reservedAt: 'ASC' } }),
      this.getOrCreateSubscription(actor.tenantId, actor.outletId),
    ]);
    const providerSales = ['swiggy', 'zomato'].map((provider) => ({ provider, orders: online.filter((o) => o.provider === provider).length, salesPaise: online.filter((o) => o.provider === provider).reduce((sum, o) => sum + o.totalPaise, 0) }));
    const now = new Date();
    const todayReservations = reservations.filter((r) => r.reservedAt.toDateString() === now.toDateString());
    return { range: { from: start, to: end }, cards: { onlineOrders: online.length, onlineRevenuePaise: online.reduce((sum, o) => sum + o.totalPaise, 0), activeCoupons, couponRedemptions: 0, guestsWaiting: waiting, todayReservations: todayReservations.length, upcomingReservations: reservations.filter((r) => r.reservedAt > now && ['pending', 'confirmed'].includes(r.status)).length, plan: subscription.planCode }, charts: { swiggyVsZomato: providerSales, orderSourceDistribution: providerSales } };
  }

  async validateCoupon(tenantId: string, code: string, billPaise: number) {
    const coupon = await this.couponRepo.findOne({
      where: { tenantId, code: code.toUpperCase(), isActive: true },
    });
    if (!coupon) throw new BadRequestException('Invalid coupon code');
    if (coupon.usedCount >= coupon.usageLimit) throw new BadRequestException('Coupon usage limit reached');
    if (billPaise < coupon.minBillPaise) throw new BadRequestException('Bill below coupon minimum');
    if (coupon.expiresAt && coupon.expiresAt.getTime() < Date.now()) {
      throw new BadRequestException('Coupon expired');
    }
    return coupon;
  }

  async createCampaign(
    actor: AuthenticatedUser,
    body: { name: string; channel: 'whatsapp' | 'email' | 'sms'; segment: string; messageText: string },
  ) {
    return this.campaignRepo.save(
      this.campaignRepo.create({
        tenantId: actor.tenantId,
        outletId: actor.outletId,
        ...body,
        status: 'scheduled',
      }),
    );
  }

  async listCampaigns(tenantId: string) {
    return this.campaignRepo.find({ where: { tenantId }, order: { createdAt: 'DESC' } });
  }

  async askOwnerAssistant(actor: AuthenticatedUser, question: string, topic?: unknown, history?: unknown, conversationId?: string) {
    const result = await askHotelAi(this.orderRepo, actor, question, topic, history);
    await this.aiLogRepo.save(this.aiLogRepo.create({
      tenantId: actor.tenantId, outletId: actor.outletId, userId: actor.userId,
      feature: 'owner_chat', prompt: result.intent, response: 'proposal' in result && result.proposal ? 'preview' : result.orderDraft ? 'draft' : result.provider,
    }));
    try {
      const saved = await saveAiTurn(this.orderRepo.manager, actor, { conversationId, question, reply: result });
      return { ...result, ...saved, retentionNotice: AI_HISTORY_NOTICE };
    } catch {
      return { ...result, retentionDays: AI_HISTORY_RETENTION_DAYS, retentionNotice: AI_HISTORY_NOTICE };
    }
  }

  async analyzeAiDocument(actor: AuthenticatedUser, buffer: Buffer, question?: string, mimetype?: string, conversationId?: string) {
    const result = await analyzeHotelDocument(buffer, question, mimetype);
    await this.aiLogRepo.save(this.aiLogRepo.create({
      tenantId: actor.tenantId, outletId: actor.outletId, userId: actor.userId,
      feature: 'owner_scan', prompt: 'scan', response: result.provider,
    }));
    try {
      const label = typeof question === 'string' && question.trim() && question.trim().toLowerCase() !== 'scan document'
        ? `Document scan · ${question.trim()}`
        : 'Scanned document';
      const saved = await saveAiTurn(this.orderRepo.manager, actor, { conversationId, question: label, reply: result });
      return { ...result, ...saved, retentionNotice: AI_HISTORY_NOTICE };
    } catch {
      return { ...result, retentionDays: AI_HISTORY_RETENTION_DAYS, retentionNotice: AI_HISTORY_NOTICE };
    }
  }

  listConversations(actor: AuthenticatedUser) {
    return listAiConversations(this.orderRepo.manager, actor);
  }

  getConversation(actor: AuthenticatedUser, id: string) {
    return getAiConversation(this.orderRepo.manager, actor, id);
  }

  deleteConversation(actor: AuthenticatedUser, id: string) {
    return deleteAiConversation(this.orderRepo.manager, actor, id);
  }

  async confirmAiOrderDraft(actor: AuthenticatedUser, body: ConfirmOrderDraftInput) {
    const confirmed = await confirmOrderDraft(
      { orderRepo: this.orderRepo, aiLogRepo: this.aiLogRepo, ordersService: this.ordersService },
      actor,
      body,
    );
    if (body?.conversationId) {
      await recordConfirmedOrderInHistory(
        this.orderRepo.manager,
        actor,
        body.conversationId,
        body.messageId,
        confirmed,
      ).catch(() => {});
    }
    return confirmed;
  }

  async getOrCreateSubscription(tenantId: string, outletId: string) {
    let sub = await this.subRepo.findOne({ where: { tenantId } });
    if (!sub) {
      // The trigger assigns the current Free features. Concurrent first logins
      // must never replace an existing subscription.
      await this.subRepo.createQueryBuilder().insert().values({
        tenantId,outletId,planCode:'free',status:'active',entitlements:[]
      }).orIgnore().execute();
      sub=await this.subRepo.findOneOrFail({where:{tenantId}});
    }
    if(sub.requiresPayment) return Object.assign(sub,{paymentRequired:blocked(sub)},blocked(sub)?{entitlements:[]}:{}); 
    if ((sub.isTest && checkoutMode() !== 'test') || (sub.expiresAt && sub.expiresAt.getTime() <= Date.now()) || sub.status==='cancelled') {
      return Object.assign(sub,{expiredAt:sub.expiresAt && sub.expiresAt.getTime() <= Date.now() ? sub.expiresAt : null,planCode:'free' as const,entitlements:PLAN_ENTITLEMENTS.free,status:'active' as const,isTest:false,expiresAt:null});
    }
    return sub;
  }

  async changePlan(tenantId: string, outletId: string, planCode: PlanCode) {
    if (planCode !== 'free') throw new ForbiddenException('Paid plans require a verified Razorpay payment');
    const sub = await this.getOrCreateSubscription(tenantId, outletId);
    sub.isTest=false; sub.expiresAt=null; sub.renewsAt=null; sub.cancelledAt=null;
    if(sub.requiresPayment) throw new ForbiddenException('Choose a paid plan');
    sub.planCode = planCode;
    sub.status = 'active';
    sub.entitlements = PLAN_ENTITLEMENTS[planCode];
    return this.subRepo.save(sub);
  }

  async assertEntitlement(tenantId: string, outletId: string, feature: string) {
    const sub = await this.getOrCreateSubscription(tenantId, outletId);
    if (!sub.entitlements.includes(feature)) {
      throw new ForbiddenException(`Feature "${feature}" requires a higher SaaS plan`);
    }
    return true;
  }

}

@Injectable()
export class SubscriptionCheckoutService {
  constructor(private readonly db: DataSource, private readonly growth: GrowthService) {}

  get renewals() { return new Renewals(this.db,()=>this.config(),PLAN_ENTITLEMENTS); }
  private timer?: NodeJS.Timeout;
  onModuleInit() {
    this.timer=setInterval(()=>void this.renewals.reconcile().catch(()=>console.error('Subscription reconciliation unavailable')),60000);
    this.timer.unref();
  }
  onModuleDestroy() { clearInterval(this.timer); }

  private config() {
    const keyId=process.env.SAAS_RAZORPAY_KEY_ID;
    const secret=process.env.SAAS_RAZORPAY_KEY_SECRET;
    if(!keyId?.startsWith('rzp_'+checkoutMode()+'_') || !secret) throw new ServiceUnavailableException('Subscription checkout is not configured');
    return {keyId,client:new RazorpayClient(keyId,secret)};
  }

  buyer(user:AuthenticatedUser,input?:Parameters<typeof billingProfile>[2]){
    return billingProfile(this.db,user,input);
  }
  invoice(user:AuthenticatedUser,id:string){return invoiceDetails(this.db,user,id);}
  history(user:AuthenticatedUser,view:string,page:string){
    return billingHistory(this.db,user,view,page);
  }
  async trial() {
    return (await this.db.query('SELECT enabled,days FROM saas_policy'))[0];
  }
  async plans() {
    return this.db.query(`SELECT plan_code AS "planCode",display_name AS name,features,summary,base_tier AS tier,json_build_object('monthly',monthly,'yearly',yearly) AS prices
      FROM saas_prices WHERE published ORDER BY monthly,plan_code`);
  }

  async create(actor: AuthenticatedUser, plan:string, cycle:string, expectedAmount?:number, recurring=false) {
    if(typeof plan!=='string' || !/^[a-z][a-z0-9_-]{1,23}$/.test(plan) || !['monthly','yearly'].includes(cycle)) throw new BadRequestException('Invalid plan or cycle');
    const {keyId,client}=this.config();
    const [price]=await this.db.query('SELECT monthly,yearly FROM saas_prices WHERE plan_code=$1 AND published',[plan]);
    const amount=price?.[cycle];
    if(!Number.isSafeInteger(amount) || amount<=0 || amount!==expectedAmount) throw new BadRequestException('Price changed. Refresh and confirm the new price.');
    const sub = await this.growth.getOrCreateSubscription(actor.tenantId, actor.outletId);
    if(recurring) return {mode:checkoutMode(), ...await this.renewals.start(actor.tenantId,actor.outletId,sub.requiresPayment && (blocked(sub)||sub.status==='trial') ? {...sub,planCode:'free',expiresAt:null}:sub,plan,cycle,amount)};
    await this.renewals.assertUnlocked(actor.tenantId);
    await this.db.query(`UPDATE subscription_checkout_attempts SET state='abandoned' WHERE tenant_id=$1 AND state='creating' AND created_at<now()-interval '2 minutes'`,[actor.tenantId]);
    const [pending] = await this.db.query(`SELECT * FROM subscription_checkout_attempts WHERE tenant_id=$1 AND state IN ('creating','created')`, [actor.tenantId]);
    const recover=pending?.state==='creating';
    if (pending) {
      const matches=pending.outlet_id===actor.outletId && pending.plan_code===plan && pending.billing_cycle===cycle && pending.key_id===keyId && pending.amount_paise===amount;
      if(recover) {
        if(!matches || !pending.checked_at) throw new BadRequestException('Checkout is being prepared. Try again shortly.');
        const claimed=await this.db.query(`UPDATE subscription_checkout_attempts SET checked_at=now()
          WHERE id=$1 AND state='creating' AND checked_at<now()-interval '10 seconds' RETURNING id`,[pending.id]);
        if(!claimed.length) throw new OrderPending();
      } else if (!matches) {
        await this.db.query("UPDATE subscription_checkout_attempts SET state='superseded' WHERE id=$1 AND state='created'",[pending.id]);
      } else
      return { attemptId: pending.id, keyId, razorpayOrderId: pending.razorpay_order_id, amount, currency: 'INR', mode: checkoutMode() };
    }
    const id = recover ? pending.id : crypto.randomUUID();
    if(!recover) try {
      await this.db.query(`INSERT INTO subscription_checkout_attempts(id, tenant_id, outlet_id, subscription_id, plan_code, billing_cycle, amount_paise, key_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, actor.tenantId, actor.outletId, sub.id, plan, cycle, amount, keyId]);
    } catch (error) {
      if ((error as any)?.code === '23505') throw new BadRequestException('A checkout is already pending; contact support if it cannot be completed');
      throw error;
    }
    const order = await client.createPlanOrder(amount,id,recover).catch(async err=>{
      await this.db.query("UPDATE subscription_checkout_attempts SET state=$2,checked_at=now(),updated_at=now() WHERE id=$1 AND state='creating'",[id,err instanceof OrderPending?'creating':'failed']);
      throw err;
    });
    const saved=await this.db.query(`UPDATE subscription_checkout_attempts SET razorpay_order_id=$1, state='created', updated_at=now() WHERE id=$2 AND state='creating' RETURNING id`, [order.id, id]);
    if(!saved.length) throw new BadRequestException('Checkout changed. Refresh the plans before paying.');
    return { attemptId: id, keyId, razorpayOrderId: order.id, amount, currency: 'INR', mode: checkoutMode() };
  }

  async verify(actor: AuthenticatedUser, id: string, paymentId: string, signature: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id || '') || typeof paymentId !== 'string' || typeof signature !== 'string') throw new BadRequestException('Invalid payment details');
    const [attempt] = await this.db.query(`SELECT * FROM subscription_checkout_attempts WHERE id=$1 AND tenant_id=$2 AND outlet_id=$3`, [id, actor.tenantId, actor.outletId]);
    if (!attempt || !['created', 'paid'].includes(attempt.state)) throw new BadRequestException('Checkout not found');
    const { keyId, client } = this.config();
    if (keyId !== attempt.key_id) throw new ServiceUnavailableException('Payment account changed; contact support');
    client.verifyCheckoutSignature(attempt.razorpay_order_id, paymentId, signature);
    return this.activate(attempt,paymentId);
  }

  async webhook(raw:Buffer, signature:string, body:any) {
    verifyRazorpayWebhook(raw,signature,process.env.SAAS_RAZORPAY_WEBHOOK_SECRET || '');
    if(body?.event?.startsWith('subscription.')) return this.renewals.webhook(body.payload?.subscription?.entity?.id);
    if(body?.event!=='payment.captured') return {ignored:true};
    const payment=body.payload?.payment?.entity;
    const [attempt]=await this.db.query('SELECT * FROM subscription_checkout_attempts WHERE razorpay_order_id=$1',[payment?.order_id]);
    if(!attempt) return {ignored:true};
    return this.activate(attempt,payment.id);
  }

  private async activate(attempt:any,paymentId:string) {
    const {keyId,client}=this.config();
    if (keyId!==attempt.key_id) throw new ServiceUnavailableException('Payment account changed');
    await client.assertCapturedPayment(paymentId,attempt.razorpay_order_id,attempt.amount_paise);
    const id=attempt.id,actor={tenantId:attempt.tenant_id};
    const test=checkoutMode()==='test';
    return this.db.transaction(async (manager) => {
      const [locked] = await manager.query(`SELECT * FROM subscription_checkout_attempts WHERE id=$1 AND tenant_id=$2 FOR UPDATE`, [id, actor.tenantId]);
      if (locked.state === 'paid' || locked.state==='review') {
        if (locked.razorpay_payment_id !== paymentId) throw new BadRequestException('Another payment was already recorded');
        return { verified: true, deduplicated: true, activated: locked.state==='paid', mode: checkoutMode() };
      }
      const [sub]=await manager.query('SELECT * FROM subscriptions WHERE id=$1 AND tenant_id=$2 FOR UPDATE',[locked.subscription_id,locked.tenant_id]);
      if(!sub || locked.state!=='created' || (test && sub.status==='active' && sub.plan_code!=='free' && !sub.is_test && (!sub.expires_at || sub.expires_at>new Date()))) {
        await manager.query("UPDATE subscription_checkout_attempts SET state='review',razorpay_payment_id=$1 WHERE id=$2",[paymentId,id]);
        return {activated:false,mode:checkoutMode()};
      }
      await manager.query(`UPDATE subscriptions SET plan_code=$1::varchar, billing_cycle=$2::varchar, status='active',is_test=$3,
        entitlements=$4,starts_at=now(),expires_at=(CASE WHEN plan_code=$1::varchar AND is_test=$3 AND status='active' THEN greatest(now(),expires_at) ELSE now() END)
        + CASE WHEN $2::varchar='yearly' THEN interval '1 year' ELSE interval '1 month' END,
        cancelled_at=NULL,renews_at=NULL,updated_at=now() WHERE id=$5`,[locked.plan_code,locked.billing_cycle,test,JSON.stringify(PLAN_ENTITLEMENTS[(await manager.query('SELECT base_tier FROM saas_prices WHERE plan_code=$1',[locked.plan_code]))[0].base_tier]),sub.id]);
      await manager.query(`UPDATE subscription_checkout_attempts SET state='paid', razorpay_payment_id=$1, updated_at=now() WHERE id=$2`, [paymentId, id]);
      await recordPayment(manager,{tenant:actor.tenantId,outlet:locked.outlet_id,subscription:locked.subscription_id,
        plan:locked.plan_code,cycle:locked.billing_cycle,amount:locked.amount_paise,test,payment:paymentId,attemptId:id});
      return { verified: true, deduplicated: false, mode: checkoutMode(), activated: true };
    });
  }
}

@Injectable()
export class AiHistoryRetentionService {
  constructor(private readonly db: DataSource) {}
  private startup?: NodeJS.Timeout;
  private interval?: NodeJS.Timeout;
  onModuleInit() {
    this.startup = setTimeout(() => {
      void runAiHistoryMaintenance(this.db).catch(() => console.error('AI history maintenance unavailable'));
    }, 30000);
    this.startup.unref();
    this.interval = setInterval(() => {
      void runAiHistoryMaintenance(this.db).catch(() => console.error('AI history maintenance unavailable'));
    }, 6 * 60 * 60 * 1000);
    this.interval.unref();
  }
  onModuleDestroy() {
    if (this.startup) clearTimeout(this.startup);
    if (this.interval) clearInterval(this.interval);
  }
}

@Controller('api/v1')
export class GrowthController {
  constructor(private readonly growthService: GrowthService, private readonly checkout: SubscriptionCheckoutService) {}

  @RequirePermissions(PermissionKey.VIEW_REPORTS)
  @Post('adstudio/coupons')
  createCoupon(@CurrentUser() u: AuthenticatedUser, @Body() body: any) {
    return this.growthService.createCoupon(u, body);
  }

  @RequirePermissions(PermissionKey.VIEW_REPORTS)
  @Get('adstudio/coupons')
  listCoupons(@CurrentUser() u: AuthenticatedUser) {
    return this.growthService.listCoupons(u.tenantId);
  }

  @Post('adstudio/coupons/validate')
  async validateCoupon(
    @CurrentUser() u: AuthenticatedUser,
    @Body() body: { code: string; billPaise: number; outletId?: string },
  ) {
    const code = (body.code || '').trim().toUpperCase();
    const all = await this.growthService.listCoupons(u.tenantId);
    const coupon = all.find((c) => c.code.toUpperCase() === code);
    if (!coupon) return { valid: false, discountPaise: 0, reason: `Coupon "${code}" not found` };
    if (!coupon.isActive) return { valid: false, discountPaise: 0, reason: 'Coupon is inactive' };
    const targetOutlet = body.outletId || u.outletId;
    if (coupon.outletId && targetOutlet && coupon.outletId !== targetOutlet) {
      return { valid: false, discountPaise: 0, reason: 'Coupon is not valid at this outlet' };
    }
    if (coupon.expiresAt && new Date(coupon.expiresAt).getTime() < Date.now()) {
      return { valid: false, discountPaise: 0, reason: 'Coupon has expired' };
    }
    if (coupon.usedCount >= coupon.usageLimit) {
      return { valid: false, discountPaise: 0, reason: 'Coupon usage limit reached' };
    }
    if ((body.billPaise || 0) < coupon.minBillPaise) {
      return {
        valid: false,
        discountPaise: 0,
        reason: `Minimum bill ₹${(coupon.minBillPaise / 100).toFixed(2)} required`,
      };
    }
    const discountPaise =
      coupon.discountType === 'percent'
        ? Math.round(((body.billPaise || 0) * coupon.discountValue) / 100)
        : Math.min(coupon.discountValue, body.billPaise || 0);
    if (coupon.startsAt && new Date(coupon.startsAt).getTime() > Date.now()) return { valid: false, discountPaise: 0, reason: 'Coupon is not active yet' };
    return { valid: true, coupon, discountPaise: coupon.maxDiscountPaise ? Math.min(discountPaise, coupon.maxDiscountPaise) : discountPaise };
  }

  @RequirePermissions(PermissionKey.VIEW_REPORTS)
  @Post('adstudio/campaigns')
  createCampaign(@CurrentUser() u: AuthenticatedUser, @Body() body: any) {
    return this.growthService.createCampaign(u, body);
  }

  @RequirePermissions(PermissionKey.VIEW_REPORTS)
  @Get('adstudio/campaigns')
  listCampaigns(@CurrentUser() u: AuthenticatedUser) {
    return this.growthService.listCampaigns(u.tenantId);
  }

  @RequirePermissions(PermissionKey.VIEW_REPORTS)
  @Post('ai/assistant')
  @UseInterceptors(FileInterceptor('file',{limits:{fileSize:8*1024*1024,files:1,fields:6}}))
  askAi(
    @CurrentUser() u: AuthenticatedUser,
    @Body('question') question: string,
    @Body('topic') topic: unknown,
    @Body('history') history: unknown,
    @Body('conversationId') conversationId: string | undefined,
    @UploadedFile() file?: { buffer: Buffer; mimetype?: string },
  ) {
    if (file?.buffer?.length) return this.growthService.analyzeAiDocument(u, file.buffer, question, file.mimetype, conversationId);
    if (file || !question?.trim?.()) throw new BadRequestException('Choose a non-empty PDF, JPEG or PNG, or type a question.');
    return this.growthService.askOwnerAssistant(u, question, topic, history, conversationId);
  }

  @RequirePermissions(PermissionKey.VIEW_REPORTS)
  @Get('ai/conversations')
  listAiConversations(@CurrentUser() u: AuthenticatedUser) {
    return this.growthService.listConversations(u);
  }

  @RequirePermissions(PermissionKey.VIEW_REPORTS)
  @Get('ai/conversations/:id')
  getAiConversation(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string) {
    return this.growthService.getConversation(u, id);
  }

  @RequirePermissions(PermissionKey.VIEW_REPORTS)
  @Delete('ai/conversations/:id')
  deleteAiConversation(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string) {
    return this.growthService.deleteConversation(u, id);
  }

  @RequirePermissions(PermissionKey.VIEW_REPORTS, PermissionKey.CREATE_ORDER)
  @Post('ai/orders/confirm')
  confirmAiOrder(@CurrentUser() u: AuthenticatedUser, @Body() body: ConfirmOrderDraftInput) {
    return this.growthService.confirmAiOrderDraft(u, body);
  }

  @Post('growth/aggregator/simulate/:provider')
  @RequirePermissions(PermissionKey.CREATE_ORDER)
  simulateAggregator(@CurrentUser() u: AuthenticatedUser, @Param('provider') provider: 'swiggy' | 'zomato') {
    if (!['swiggy', 'zomato'].includes(provider)) throw new BadRequestException('Only swiggy or zomato simulation is supported');
    return this.growthService.simulateAggregator(u, provider);
  }

  @Post('growth/aggregator/:id/accept')
  @RequirePermissions(PermissionKey.CREATE_ORDER)
  acceptAggregator(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string) { return this.growthService.acceptAggregator(u, id); }

  @Get('growth/aggregator/orders')
  @RequirePermissions(PermissionKey.CREATE_ORDER)
  listAggregator(@CurrentUser() u: AuthenticatedUser) { return this.growthService.listAggregator(u); }

  @Patch('growth/aggregator/:id/status')
  @RequirePermissions(PermissionKey.CREATE_ORDER)
  updateAggregator(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string, @Body('status') status: string) { return this.growthService.updateAggregator(u, id, status); }

  @Get('growth/dashboard')
  @RequirePermissions(PermissionKey.VIEW_REPORTS)
  dashboard(@CurrentUser() u: AuthenticatedUser, @Query('from') from?: string, @Query('to') to?: string) { return this.growthService.dashboard(u, from, to); }

  @Get('saas/buyer')
  buyer(@CurrentUser() user:AuthenticatedUser){return this.checkout.buyer(user);}

  @Patch('saas/buyer')
  saveBuyer(@CurrentUser() user:AuthenticatedUser,@Body() body:Parameters<typeof billingProfile>[2]){
    return this.checkout.buyer(user,body);
  }

  @Get('saas/invoices/:id')
  invoice(@CurrentUser() user:AuthenticatedUser,@Param('id') id:string){return this.checkout.invoice(user,id);}

  @Get('saas/history')
  history(@CurrentUser() u:AuthenticatedUser,@Query('view') view='payments',@Query('page') page='0'){
    return this.checkout.history(u,view,page);
  }

  // Every signed-in employee needs this check, including kitchen-only roles.
  @Get('saas/access')
  async getAccess(@CurrentUser() u:AuthenticatedUser){
    const sub=await this.growthService.getOrCreateSubscription(u.tenantId,u.outletId);
    return {id:u.userId,tenantId:u.tenantId,name:u.name,outletId:u.outletId,outletType:u.outletType,role:u.roleName,permissions:u.permissions,...(u.roleName==='owner'?{planCode:sub.planCode,billingCycle:sub.billingCycle,isTest:sub.isTest}:{}),
      status:sub.status,requiresPayment:sub.requiresPayment,expiresAt:sub.expiresAt,
      paymentRequired:sub.requiresPayment && blocked(sub),entitlements:withLocalAssistant(sub.entitlements,u.restrictedMenus)};
  }

  @RequirePermissions(PermissionKey.VIEW_REPORTS)
  @Get('saas/subscription')
  async getSub(@CurrentUser() u: AuthenticatedUser) {
    const sub=await this.growthService.getOrCreateSubscription(u.tenantId,u.outletId);
    if(u.roleName!=='owner') return {...sub,entitlements:withLocalAssistant(sub.entitlements,u.restrictedMenus)};
    const row=await this.checkout.renewals.latest(u.tenantId);
    return {...sub,entitlements:withLocalAssistant(sub.entitlements,u.restrictedMenus),renewal:row && {subscriptionId:row.mandate_id,status:row.mandate_status,
      active:row.state==='recurring',plan:row.plan_code,cycle:row.billing_cycle,amount:row.amount_paise,nextCharge:row.next_charge}};
  }

  @Post('saas/renewal/:action')
  renewal(@CurrentUser() u:AuthenticatedUser,@Param('action') action:string,@Body() body:{paymentId?:string;signature?:string;subscriptionId?:string}) {
    if(u.roleName!=='owner') throw new ForbiddenException('Owner access required');
    if(!['verify','refresh','cancel'].includes(action)) throw new BadRequestException('Unknown renewal action');
    return this.checkout.renewals.action(u.tenantId,action,body);

  }

  @Patch('saas/subscription')
  async changePlan(@CurrentUser() u: AuthenticatedUser, @Body('planCode') planCode: PlanCode) {
    if (u.roleName !== 'owner') throw new ForbiddenException('Owner access required');
    await this.checkout.renewals.assertUnlocked(u.tenantId);
    return this.growthService.changePlan(u.tenantId, u.outletId, planCode);
  }

  @Post('saas/checkout')
  createCheckout(@CurrentUser() u: AuthenticatedUser, @Body() body: { planCode: string; billingCycle: string; expectedAmount:number; recurring?:boolean }) {
    if (u.roleName !== 'owner') throw new ForbiddenException('Owner access required');
    return this.checkout.create(u, body.planCode, body.billingCycle,body.expectedAmount,body.recurring===true);
  }

  @Get('saas/plans')
  @Public()
  async getPlans() { return { mode: checkoutMode(), plans: await this.checkout.plans(), trial:await this.checkout.trial() }; }

  @Public() @Post('saas/webhook')
  webhook(@Req() req:{rawBody:Buffer},@Headers('x-razorpay-signature') signature:string,@Body() body:unknown){
    return this.checkout.webhook(req.rawBody,signature,body);
  }

  @Post('saas/checkout/:id/verify')
  verifyCheckout(@CurrentUser() u: AuthenticatedUser, @Param('id') id: string, @Body() body: { paymentId: string; signature: string }) {
    if (u.roleName !== 'owner') throw new ForbiddenException('Owner access required');
    return this.checkout.verify(u, id, body.paymentId, body.signature);
  }


}

@Module({
  imports: [
    AuthModule,
    OrdersModule,
    TypeOrmModule.forFeature([
      CouponEntity,
      CampaignEntity,
      AiLogEntity,
      SubscriptionEntity,
      OrderEntity,
      TenantEntity,
      WaitlistEntity,
      ReservationEntity,
      AggregatorOrderEntity,
      TableEntity,
      MenuItemEntity,
    ]),
  ],
  controllers: [GrowthController, SwiggyController],
  providers: [GrowthService, SubscriptionCheckoutService, AiHistoryRetentionService, SwiggyBridge],
  exports: [GrowthService],
})
export class GrowthModule {}
