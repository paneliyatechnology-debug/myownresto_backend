import {publicChannelEnabled} from './catalog';
import { BadRequestException, Body, Controller, ForbiddenException, Get, Headers, Injectable, OnModuleDestroy, OnModuleInit, Param, Patch, Post, Req, UnauthorizedException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { AuthenticatedUser, CurrentUser, Public } from '../auth/decorators/auth.decorators';
import { encryptPaymentSecret, decryptPaymentSecret } from '../payments/razorpay-account.service';
import { OrdersService } from '../orders/orders.service';
import { AggregatorOrderEntity } from './growth.module';

@Injectable()
export class SwiggyBridge implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  constructor(private readonly db: DataSource, private readonly orders: OrdersService) {}
  onModuleInit() { this.timer = setInterval(() => void this.tick().catch(() => undefined), 15000); this.timer.unref(); }
  onModuleDestroy() { if(this.timer) clearInterval(this.timer); }
  private owner(a: AuthenticatedUser) { if(a.roleName !== 'owner') throw new ForbiddenException(); }
  async settings(a: AuthenticatedUser) {
    this.owner(a);
    const [row] = await this.db.query('SELECT restaurant_id,enabled FROM swiggy_connections WHERE tenant_id=$1 AND outlet_id=$2',[a.tenantId,a.outletId]);
    return { restaurantId: row?.restaurant_id ?? '', enabled: row?.enabled ?? false, outboundConfigured: !!process.env.SWIGGY_BRIDGE_STATUS_URL };
  }
  async save(a: AuthenticatedUser, input: { restaurantId: string; secret?: string; enabled: boolean }) {
    this.owner(a);
    if(typeof input.restaurantId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(input.restaurantId) || typeof input.enabled !== 'boolean') throw new BadRequestException('Enter a valid restaurant ID and connection state');
    if(input.enabled && !process.env.SWIGGY_BRIDGE_STATUS_URL?.startsWith('https://')) throw new BadRequestException('Configure the HTTPS partner status endpoint first');
    const [old] = await this.db.query('SELECT encrypted_secret,restaurant_id FROM swiggy_connections WHERE tenant_id=$1 AND outlet_id=$2',[a.tenantId,a.outletId]);
    if(!input.secret && (!old || old.restaurant_id !== input.restaurantId)) throw new BadRequestException('Enter the bridge signing secret');
    if(input.secret && (typeof input.secret !== 'string' || input.secret.length < 32)) throw new BadRequestException('Use a signing secret of at least 32 characters');
    const secret = input.secret ? encryptPaymentSecret(input.secret,a.tenantId) : old.encrypted_secret;
    await this.db.query(`INSERT INTO swiggy_connections(tenant_id,outlet_id,restaurant_id,encrypted_secret,enabled) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(outlet_id) DO UPDATE SET restaurant_id=EXCLUDED.restaurant_id,encrypted_secret=EXCLUDED.encrypted_secret,enabled=EXCLUDED.enabled
      WHERE swiggy_connections.tenant_id=EXCLUDED.tenant_id`,[a.tenantId,a.outletId,input.restaurantId,secret,input.enabled]);
    return this.settings(a);
  }
  async receive(raw: Buffer, signature: string, body: any) {
    if(!Buffer.isBuffer(raw) || typeof body?.restaurantId !== 'string') throw new UnauthorizedException();
    const [c] = await this.db.query('SELECT * FROM swiggy_connections WHERE restaurant_id=$1 AND enabled=true',[body.restaurantId]);
    if(!c || !/^[a-fA-F0-9]{64}$/.test(signature || '')) throw new UnauthorizedException();
    const expected = createHmac('sha256',decryptPaymentSecret(c.encrypted_secret,c.tenant_id)).update(raw).digest();
    if(!timingSafeEqual(expected,Buffer.from(signature,'hex'))) throw new UnauthorizedException();
    if(typeof body.orderId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(body.orderId) || !Array.isArray(body.items) || !body.items.length || body.items.length > 100 ||
      body.items.some((i:any)=> !i || typeof i.itemId !== 'string' || !/^[0-9a-f-]{36}$/i.test(i.itemId) || !Number.isSafeInteger(i.quantity) || i.quantity < 1 || i.quantity > 100)) throw new BadRequestException('Invalid order');
    if(!await publicChannelEnabled(this.db.manager,c.tenant_id,c.outlet_id,'aggregators'))throw new ForbiddenException('Channel unavailable');
    const menu = await this.db.query('SELECT id,base_price_paise,is_available,online_available FROM items WHERE tenant_id=$1 AND outlet_id=$2 AND deleted_at IS NULL',[c.tenant_id,c.outlet_id]);
    const mapped = body.items.map((i:any)=>({itemId:i.itemId,quantity:i.quantity,unitPricePaise:menu.find((m:any)=>m.id===i.itemId)?.base_price_paise}));
    if(mapped.some((i:any)=> !menu.some((m:any)=>m.id===i.itemId && m.is_available && m.online_available))) throw new BadRequestException('Unknown or unavailable delivery item');
    const total = mapped.reduce((s:number,i:any)=>s+i.quantity*i.unitPricePaise,0);
    const rows = await this.db.query(`INSERT INTO aggregator_orders(tenant_id,outlet_id,provider,external_order_id,status,raw_payload,items,total_paise,payment_status)
      VALUES($1,$2,'swiggy',$3,'new',$4,$5,$6,'pending')
      ON CONFLICT(tenant_id,provider,external_order_id) DO NOTHING RETURNING id`,[c.tenant_id,c.outlet_id,body.orderId,JSON.stringify({mode:'bridge'}),JSON.stringify(mapped),total]);
    return { received:true, duplicate:!rows.length };
  }
  async accept(a: AuthenticatedUser, id: string) {
    const [c] = await this.db.query('SELECT enabled FROM swiggy_connections WHERE tenant_id=$1 AND outlet_id=$2',[a.tenantId,a.outletId]);
    if(!c?.enabled) throw new BadRequestException('Swiggy connection disabled');
    // Serialize acceptance across requests. POS clientOrderId makes retries safe.
    return this.db.transaction(async m=>{
      const order = await m.findOne(AggregatorOrderEntity,{where:{id,tenantId:a.tenantId,outletId:a.outletId,provider:'swiggy'},lock:{mode:'pessimistic_write'}});
      if(!order || order.rawPayload?.mode !== 'bridge') throw new BadRequestException('Swiggy order not found');
      if(order.internalOrderId) return {onlineOrder:order,deduplicated:true};
      if(order.status !== 'new') throw new BadRequestException('Order is not new');
      const created = await this.orders.createOrSyncOrder(a,{clientOrderId:'swiggy:'+createHash('sha256').update(a.outletId+':'+order.externalOrderId).digest('hex'),orderType:'delivery',items:order.items},'live');
      await this.orders.sendKot(a,created.order.id);
      order.internalOrderId=created.order.id; order.status='accepted';
      await m.save(order);
      await m.query("INSERT INTO swiggy_outbox(outlet_id,order_id,status) VALUES($1,$2,'accepted') ON CONFLICT DO NOTHING",[a.outletId,id]);
      return {onlineOrder:order,order:created.order};
    });
  }
  async status(a:AuthenticatedUser,id:string,status:string) {
    return this.db.transaction(async m=>{
      const o=await m.findOne(AggregatorOrderEntity,{where:{id,tenantId:a.tenantId,outletId:a.outletId,provider:'swiggy'},lock:{mode:'pessimistic_write'}});
      if(!o || o.rawPayload?.mode !== 'bridge') throw new BadRequestException('Swiggy order not found');
      const transitions:Record<string,string[]>={new:['rejected'],accepted:[],preparing:[],ready:['picked_up'],picked_up:['delivered']};
      if(o.status===status) return o;
      if(!transitions[o.status]?.includes(status)) throw new BadRequestException('Invalid status transition');
      o.status=status; await m.save(o);
      await m.query('INSERT INTO swiggy_outbox(outlet_id,order_id,status) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[a.outletId,id,status]);
      return o;
    });
  }
  private async tick() {
    await this.db.transaction(async m=>{
      const rows=await m.query(`SELECT a.id,a.outlet_id,a.status,
        CASE WHEN NOT EXISTS(SELECT 1 FROM kots k WHERE k.order_id=a.internal_order_id AND k.tenant_id=a.tenant_id AND NOT k.is_void_kot AND k.status NOT IN ('ready','served'))
          AND EXISTS(SELECT 1 FROM kots k WHERE k.order_id=a.internal_order_id AND k.tenant_id=a.tenant_id AND NOT k.is_void_kot)
          THEN 'ready' ELSE 'preparing' END AS next
        FROM aggregator_orders a JOIN swiggy_connections c ON c.outlet_id=a.outlet_id
        WHERE a.provider='swiggy' AND a.raw_payload->>'mode'='bridge' AND a.status IN ('accepted','preparing')
          AND a.internal_order_id IS NOT NULL AND c.enabled=true
        FOR UPDATE OF a SKIP LOCKED LIMIT 100`);
      for(const r of rows) {
        if(r.status===r.next) continue;
        // Deliver preparing before ready even when the kitchen finishes between polls.
        const states=r.status==='accepted' && r.next==='ready' ? ['preparing','ready'] : [r.next];
        for(const state of states) {
          await m.query('UPDATE aggregator_orders SET status=$1,updated_at=now() WHERE id=$2',[state,r.id]);
          await m.query('INSERT INTO swiggy_outbox(outlet_id,order_id,status) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[r.outlet_id,r.id,state]);
        }
      }
    });
    await this.flush();
  }
  private async flush() {
    const url=process.env.SWIGGY_BRIDGE_STATUS_URL;
    if(this.running || !url || !url.startsWith('https://')) return;
    this.running=true;
    try {
      await this.db.transaction(async m=>{
        const rows=await m.query(`SELECT b.*,c.tenant_id,c.restaurant_id,c.encrypted_secret,o.external_order_id
          FROM swiggy_outbox b JOIN swiggy_connections c USING(outlet_id) JOIN aggregator_orders o ON o.id=b.order_id
          WHERE b.delivered_at IS NULL AND b.next_attempt<=now() AND c.enabled=true
          AND NOT EXISTS(SELECT 1 FROM swiggy_outbox prior WHERE prior.order_id=b.order_id AND prior.delivered_at IS NULL AND
            array_position(ARRAY['rejected','accepted','preparing','ready','picked_up','delivered'],prior.status)
             < array_position(ARRAY['rejected','accepted','preparing','ready','picked_up','delivered'],b.status))
          LIMIT 10 FOR UPDATE OF b SKIP LOCKED`);
        for(const r of rows) {
          try {
            const body=JSON.stringify({eventId:r.id,restaurantId:r.restaurant_id,orderId:r.external_order_id,status:r.status});
            const signature=createHmac('sha256',decryptPaymentSecret(r.encrypted_secret,r.tenant_id)).update(body).digest('hex');
            const res=await fetch(url,{method:'POST',redirect:'error',headers:{'content-type':'application/json','x-bridge-signature':signature},body,signal:AbortSignal.timeout(5000)});
            if(!res.ok) throw new Error('Delivery failed');
            await m.query('UPDATE swiggy_outbox SET delivered_at=now() WHERE id=$1',[r.id]);
          } catch { await m.query("UPDATE swiggy_outbox SET attempts=attempts+1,next_attempt=now()+interval '1 minute' WHERE id=$1",[r.id]); }
        }
      });
    } finally { this.running=false; }
  }
}

@Controller(['api/v1/swiggy','swiggy'])
export class SwiggyController {
  constructor(private readonly bridge:SwiggyBridge) {}
  @Get('connection') settings(@CurrentUser() a:AuthenticatedUser){return this.bridge.settings(a);}
  @Patch('connection') save(@CurrentUser() a:AuthenticatedUser,@Body() b:any){return this.bridge.save(a,b);}
  @Public() @Post('webhook') receive(@Req() req:any,@Headers('x-bridge-signature') sig:string,@Body() b:any){return this.bridge.receive(req.rawBody,sig,b);}
  @Post('orders/:id/accept') accept(@CurrentUser() a:AuthenticatedUser,@Param('id') id:string){
    if(!a.permissions.includes('create_order')) throw new ForbiddenException();
    return this.bridge.accept(a,id);
  }
  @Patch('orders/:id/status') status(@CurrentUser() a:AuthenticatedUser,@Param('id') id:string,@Body() b:any){
    if(!a.permissions.includes('create_order') && !a.permissions.includes('update_kds')) throw new ForbiddenException();
    return this.bridge.status(a,id,b.status);
  }
}
