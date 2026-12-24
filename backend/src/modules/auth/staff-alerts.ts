import { expiredPush, sendFirebase, validToken, webConfig } from './firebase-push';
import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Injectable, Logger, Post, ServiceUnavailableException } from '@nestjs/common';
import { DataSource, EntitySubscriberInterface, InsertEvent, QueryRunner, TransactionCommitEvent, TransactionRollbackEvent, TransactionStartEvent } from 'typeorm';
import * as push from 'web-push';
import { CurrentUser, AuthenticatedUser } from './decorators/auth.decorators';
import { AccessGateway } from './access.gateway';
import { blocked } from '../growth/catalog';
import { availableFeatures, restrictedMenus } from './constants/feature-access';
import { effectivePermissions } from './constants/permissions.constant';

import { createHash, randomUUID } from 'node:crypto';
import type { KotEntity } from '../kot/entities/kot.entity';

type Device = push.PushSubscription | {endpoint:string; keys:{fcmToken:string}};
function androidScope(endpoint:string, tenant:string, outlet:string, user:string):Record<string,string> {
  return endpoint.startsWith('https://android.invalid/') ? {scope:[tenant,outlet,user].join(':')} : {};
}
async function sendDevice(device:Device, data:Record<string,string>) {
  if ('fcmToken' in device.keys) return sendFirebase(device.keys.fcmToken, data);
  const {VAPID_PUBLIC_KEY:publicKey,VAPID_PRIVATE_KEY:privateKey,VAPID_SUBJECT:subject}=process.env;
  if (!publicKey || !privateKey || !subject) throw new ServiceUnavailableException('Web Push unavailable');
  return push.sendNotification({endpoint:device.endpoint,keys:device.keys},JSON.stringify(data),{
    topic:(data.ticketId || data.id).replace(/-/g,''), TTL:data.kind==='test'?60:120,
    urgency:'high',timeout:8000,vapidDetails:{subject,publicKey,privateKey},
  });
}

type Kind = 'order' | 'kot' | 'ready' | 'served' | 'recalled';
type Alert = {ticketId?:string; id:string; orderId:string; kind:Kind; tenantId:string; outletId:string; title:string; body:string};
type Recipient = {outlet:string; tableCode:string|null; orderNumber:string; testOrder:boolean; userId:string; role:string; grants:{key:string;allowed:boolean}[]; features:string[];
  requiresPayment:boolean; status:string; expiresAt:Date|null; isTest:boolean; endpoint?:string; keys:Device['keys']};

export function eligible(kind:Kind, role:string, features:string[], rights:string[]) {
  if (kind === 'ready' || kind === 'served' || kind === 'recalled') {
    return role === 'waiter' && features.includes('pos') && rights.includes('create_order');
  }
  const head = role === 'owner' || role === 'manager';
  return kind==='kot'
    ? (head || role==='kitchen') && features.includes('kds') && rights.includes('update_kds')
    : head && features.includes('orders') && (rights.includes('view_reports') || rights.includes('settle_bill'));
}

// Do not let a client choose an arbitrary URL for server-side requests.
export function validSubscription(value:push.PushSubscription) {
  if (typeof value?.endpoint !== 'string' || value.endpoint.length>1900) return false;
  try {
    const url = new URL(value.endpoint);
    if(url.protocol!=='https:' || url.username || url.password || url.port || url.hash) return false;
    if(!['fcm.googleapis.com','updates.push.services.mozilla.com','web.push.apple.com'].includes(url.hostname)
      && !url.hostname.endsWith('.notify.windows.com') && !url.hostname.endsWith('.push.apple.com')) return false;
    const {auth,p256dh}=value.keys;
    return typeof auth==='string' && /^[\w-]{22}$/.test(auth) &&
      typeof p256dh==='string' && /^[\w-]{87}$/.test(p256dh);
  } catch { return false; }
}

@Controller('api/v1/staff-alerts')
export class StaffPushController {
  constructor(private readonly db:DataSource) {}
  @Get('key')
  key(@CurrentUser() user:AuthenticatedUser) {
    if (!['kot','order','ready'].some(kind=>eligible(kind as Kind,user.roleName,user.features||[],user.permissions)))
      throw new ForbiddenException('No order or kitchen alerts assigned');
    if(!user.sessionId)throw new BadRequestException('Please sign in again to enable device alerts.');
    const firebase = webConfig();
    if (firebase) return {firebase};
    if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY || !process.env.VAPID_SUBJECT)
      throw new ServiceUnavailableException('Device push is not configured. In-app alerts are still available.');
    return {publicKey:process.env.VAPID_PUBLIC_KEY};
  }

  @Post()
  async register(@CurrentUser() user:AuthenticatedUser,@Body() sub:push.PushSubscription & {fcmToken?:string}) {
    const {firebase} = this.key(user);
    let keys: Device['keys'];
    if (sub?.fcmToken !== undefined) {
      // An FCM endpoint is an opaque browser identifier. Never fetch it.
      if (!firebase || !validToken(sub.fcmToken) || typeof sub.endpoint !== 'string' ||
          !sub.endpoint.startsWith('https://') || sub.endpoint.length > 1900)
        throw new BadRequestException('Invalid Firebase registration');
      try {
        await sendFirebase(sub.fcmToken, {kind:'test',id:randomUUID()}, true);
      } catch (err) {
        if (expiredPush(err)) throw new BadRequestException('Firebase token expired. Reconnect this device.');
        throw new ServiceUnavailableException('Firebase could not verify this device. Please retry.');
      }
      keys = {fcmToken:sub.fcmToken};
    } else {
      if(!validSubscription(sub)) throw new BadRequestException('Use Chrome or Safari with device notifications enabled.');
      keys = {auth:sub.keys.auth,p256dh:sub.keys.p256dh};
    }
    const rows=await this.db.query(`INSERT INTO staff_push(endpoint,tenant_id,outlet_id,user_id,refresh_id,keys)
      SELECT $1,$2::uuid,$3::uuid,$4::uuid,id,$6::jsonb FROM refresh_tokens WHERE id=$5 AND user_id=$4 AND tenant_id=$2
        AND revoked_at IS NULL AND expires_at>now()
      ON CONFLICT(endpoint) DO UPDATE SET tenant_id=excluded.tenant_id,outlet_id=excluded.outlet_id,
        user_id=excluded.user_id,refresh_id=excluded.refresh_id,keys=excluded.keys,updated_at=now()
      RETURNING user_id`,[sub.endpoint,user.tenantId,user.outletId,user.userId,user.sessionId,
        JSON.stringify(keys)]);
    if(!rows.length) throw new BadRequestException('Please sign in again to enable device alerts.');
    return {ok:true};
  }

  private readonly pending = new Set<string>();

  private async device(user: AuthenticatedUser, endpoint: string) {
    this.key(user);
    if (typeof endpoint !== 'string' || !endpoint || endpoint.length > 1900) {
      throw new BadRequestException('Missing device registration');
    }
    const [device] = await this.db.query(`SELECT d.endpoint, d.keys FROM staff_push d
      JOIN refresh_tokens f ON f.id=d.refresh_id AND f.tenant_id=d.tenant_id AND f.user_id=d.user_id
      JOIN users u ON u.id=d.user_id AND u.tenant_id=d.tenant_id AND u.is_active
      WHERE d.endpoint=$1 AND d.tenant_id=$2 AND d.outlet_id=$3 AND d.user_id=$4
        AND d.refresh_id=$5 AND f.revoked_at IS NULL AND f.expires_at>now()`,
      [endpoint, user.tenantId, user.outletId, user.userId, user.sessionId]);
    if (device?.keys?.fcmToken) return webConfig() && validToken(device.keys.fcmToken) ? device as Device : null;
    return device && validSubscription(device) ? device as push.PushSubscription : null;
  }

  @Post('status')
  async status(@CurrentUser() user: AuthenticatedUser, @Body('endpoint') endpoint: string) {
    const config = this.key(user);
    const device = await this.device(user, endpoint);
    if (config.firebase && device && 'fcmToken' in device.keys) {
      return { registered:true, ...config, tokenHash:createHash('sha256').update(device.keys.fcmToken).digest('hex') };
    }
    return { registered: !!device && !config.firebase, ...config };
  }

  @Post('test')
  async test(@CurrentUser() user: AuthenticatedUser, @Body('endpoint') endpoint: string) {
    if (!await this.device(user, endpoint)) throw new BadRequestException('Reconnect this device before testing.');
    if (this.pending.has(endpoint)) throw new BadRequestException('A test is already scheduled for this device.');
    this.pending.add(endpoint);
    // Delay on the server so the browser can be closed. Check the session again at send time.
    setTimeout(async () => {
      try {
        const sub = await this.device(user, endpoint);
        if (!sub) return;
        await sendDevice(sub, {
          ...androidScope(endpoint,user.tenantId,user.outletId,user.userId),
          kind: 'test', id: randomUUID(), title: 'MyOwnResto · Test notification',
          body: 'Device alerts are working. This is a test only.',
        });
      } catch (error) {
        const status = (error as {statusCode?: number})?.statusCode;
        if (expiredPush(error)) {
          await this.db.query('DELETE FROM staff_push WHERE endpoint=$1 AND user_id=$2 AND refresh_id=$3',
            [endpoint, user.userId, user.sessionId]).catch(() => Logger.warn('Could not remove stale device', 'StaffAlerts'));
        }
        Logger.warn('Test push failed (' + (status || 'connection') + ')', 'StaffAlerts');
      } finally {
        this.pending.delete(endpoint);
      }
    }, 15000).unref();
    return { delaySeconds: 15 };
  }

  @Delete()
  async remove(@CurrentUser() user:AuthenticatedUser,@Body('endpoint') endpoint:string) {
    if(typeof endpoint!=='string')throw new BadRequestException('Missing endpoint');
    await this.db.query('DELETE FROM staff_push WHERE tenant_id=$1 AND user_id=$2 AND endpoint=$3',
      [user.tenantId,user.userId,endpoint]);
    return {ok:true};
  }
}

@Injectable()
export class StaffAlerts implements EntitySubscriberInterface {
  private readonly queue = new WeakMap<QueryRunner,Alert[][]>();
  constructor(private readonly db:DataSource,private readonly gateway:AccessGateway){
    db.subscribers.push(this);
  }

  afterInsert({metadata,entity,queryRunner}:InsertEvent<any>) {
    if(!entity?.id || !['orders','kots'].includes(metadata.tableName))return;
    const isKot=metadata.tableName==='kots';
    const {id,tenantId,outletId}=entity;
    const alert:Alert={
      id,tenantId,outletId,orderId:isKot?entity.orderId:id,kind:isKot?'kot':'order',
      title:(isKot?(entity.isVoidKot?'Void KOT':'New KOT'):'New order'),
      body:isKot?[entity.kotNumber,entity.kitchenStation].filter(Boolean).join(' · '):
        [entity.orderNumber,entity.orderType?.replace('_',' '),entity.lastEditedByName].filter(Boolean).join(' · '),
    };
    if(!queryRunner.isTransactionActive) return this.publish(alert);
    const stack=this.queue.get(queryRunner);
    if(stack?.length)stack[stack.length-1].push(alert);
  }

  afterTransactionStart({queryRunner}:TransactionStartEvent) {
    const stack=this.queue.get(queryRunner) || [];
    stack.push([]);
    this.queue.set(queryRunner,stack);
  }

  afterTransactionRollback({queryRunner}:TransactionRollbackEvent) {
    const stack=this.queue.get(queryRunner);
    stack?.pop();
    if(!stack?.length)this.queue.delete(queryRunner);
  }

  afterTransactionCommit({queryRunner}:TransactionCommitEvent) {
    const stack=this.queue.get(queryRunner);
    const events=stack?.pop() || [];
    if(stack?.length)stack[stack.length-1].push(...events);
    else {
      this.queue.delete(queryRunner);
      for(const event of events)this.publish(event);
    }
  }

  ticketChanged(ticket: KotEntity) {
    if (ticket.isVoidKot) return;
    const { tenantId, outletId, orderId, id, status, updatedAt } = ticket;
    const kind = status === 'ready' || status === 'served' ? status : 'recalled';
    this.publish({
      tenantId, outletId, orderId, ticketId: id, kind,
      id: [id, kind, updatedAt.getTime()].join(':'),
      title: kind === 'ready' ? 'KOT ready' : kind === 'served' ? 'KOT served' : 'Back in preparation',
      body: [ticket.kotNumber, ticket.kitchenStation].join(' · '),
    });
  }

  private publish(alert:Alert) {
    void this.deliver(alert).catch(()=>Logger.warn('Staff alert delivery failed','StaffAlerts'));
  }

  private async deliver(alert:Alert) {
    const {tenantId,outletId,kind}=alert;
    const targeted = Boolean(alert.ticketId);
    const roles = targeted ? ['waiter'] : kind === 'kot' ? ['owner','manager','kitchen'] : ['owner','manager'];
    // Use the original waiter, never the last editor. If a host opened the bill,
    // resolve the sender from this specific ticket's committed activity.
    const target = targeted ? `
      AND u.id=coalesce(
        (SELECT w.id FROM users w JOIN roles wr ON wr.id=w.role_id AND wr.tenant_id=$1
         WHERE w.id=b.staff_user_id AND w.tenant_id=$1 AND w.outlet_id=$2 AND wr.name='waiter'),
        (SELECT a.actor_user_id FROM order_activities a
         WHERE a.tenant_id=$1 AND a.outlet_id=$2 AND a.order_id=b.id
           AND a.action='kot_sent' AND a.actor_role='waiter' AND a.new_value->'kotIds' ? $5::text
         ORDER BY a.created_at DESC LIMIT 1)
      ) AND b.status <> 'void'
      AND EXISTS (SELECT 1 FROM kots k WHERE k.id=$5::text::uuid AND k.order_id=b.id
        AND k.tenant_id=$1 AND k.outlet_id=$2 AND k.status=$6 AND NOT k.is_void_kot)` : '';
    const params: unknown[] = [tenantId,outletId,roles,alert.orderId];
    if (targeted) params.push(alert.ticketId,kind === 'recalled' ? 'preparing' : kind);
    const rows:Recipient[]=await this.db.query(`
      SELECT u.id AS "userId", r.name AS role, s.requires_payment AS "requiresPayment",
        s.status,s.expires_at AS "expiresAt",s.is_test AS "isTest",coalesce(s.entitlements,c.free_features) AS features,
        coalesce((SELECT json_agg(json_build_object('key',p.key,'allowed',p.allowed)) FROM permissions p
          WHERE p.tenant_id=$1 AND p.role_id=r.id),'[]') AS grants,
        d.endpoint,d.keys, o.name AS outlet, seat.code AS "tableCode",
        b.order_number AS "orderNumber", b.payment_mode='test' AS "testOrder"
      FROM users u JOIN tenants t ON t.id=u.tenant_id AND t.is_active
      JOIN outlets o ON o.id=$2 AND o.tenant_id=$1 AND o.is_active
      JOIN orders b ON b.id=$4 AND b.tenant_id=$1 AND b.outlet_id=$2
      LEFT JOIN tables seat ON seat.id=b.table_id AND seat.outlet_id=$2
      JOIN roles r ON r.id=u.role_id AND r.tenant_id=$1
      CROSS JOIN saas_policy c LEFT JOIN subscriptions s ON s.tenant_id=$1
      LEFT JOIN (SELECT a.* FROM staff_push a JOIN refresh_tokens f ON f.id=a.refresh_id AND f.user_id=a.user_id
        WHERE a.tenant_id=$1 AND a.outlet_id=$2 AND f.revoked_at IS NULL AND f.expires_at>now()) d ON d.user_id=u.id
      WHERE u.tenant_id=$1 AND u.is_active AND (u.outlet_id=$2 OR r.name='owner')
        AND r.name=ANY($3::varchar[]) ${target}`,params);
    if (!rows.length) return;
    const {outlet,tableCode,orderNumber,testOrder}=rows[0];
    const message={...alert,title:(testOrder?'TEST · ':'')+alert.title,
      body:[outlet,tableCode,kind!=='order'?orderNumber:null,alert.body].filter(Boolean).join(' · ')};
    const sent=new Set<string>();
    for(const row of rows) {
      if(row.requiresPayment && blocked(row))continue;
      const rights=effectivePermissions(row.grants);
      if(!eligible(kind,row.role,availableFeatures(row.features,restrictedMenus(row.role,row.grants)),rights))continue;
      if(!sent.has(row.userId)) {
        this.gateway.staffAlert(tenantId,row.userId,message);
        sent.add(row.userId);
      }
      const {endpoint,keys}=row;
      if(!endpoint || !keys)continue;
      const data:Record<string,string>={...androidScope(endpoint,tenantId,outletId,row.userId),kind,id:message.id,title:message.title,body:message.body};
      if(alert.ticketId) data.ticketId=alert.ticketId;
      void sendDevice({endpoint,keys} as Device,data)
        .catch(async err=>{
          if(expiredPush(err)) {
            await this.db.query('DELETE FROM staff_push WHERE endpoint=$1 AND user_id=$2 AND keys=$3::jsonb',[endpoint,row.userId,JSON.stringify(keys)]);
          } else Logger.warn('Device push unavailable','StaffAlerts');
        }).catch(()=>Logger.warn('Could not remove stale subscription','StaffAlerts'));
    }
  }
}
