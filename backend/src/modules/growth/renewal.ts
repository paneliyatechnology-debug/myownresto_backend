import {recordPayment} from './subscription-tax';
import { BadRequestException, ServiceUnavailableException, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { RazorpayClient, verifyRazorpayWebhook } from '../payments/razorpay.client';

type Remote = { id:string; plan_id:string; status:string; charge_at:number|null; short_url?:string };
type Invoice = {
  subscription_id:string; status:string; payment_id:string; order_id:string;
  amount_paid:number; currency:string; billing_start:number; billing_end:number;
};
type Mandate = {
  tenant_id:string; outlet_id:string; subscription_id:string; id:string; plan_code:string;
  billing_cycle:string; amount_paise:number; key_id:string; mandate_id:string; provider_plan:string;
  state:string; mandate_status:string; next_charge:Date;
};
const terminal = ['completed','cancelled','expired'];
const table = 'subscription_checkout_attempts';
const logger = new Logger('SubscriptionRenewals');

export function paidInvoice(i:Invoice, mandate:string, amount:number, testPaidThrough?:number) {
  return i.subscription_id===mandate && i.status==='paid' && i.currency==='INR' &&
    i.amount_paid===amount && /^pay_[a-zA-Z0-9]+$/.test(i.payment_id) &&
    /^order_[a-zA-Z0-9]+$/.test(i.order_id) && Number.isSafeInteger(i.billing_start) &&
    Number.isSafeInteger(i.billing_end) && i.billing_end>i.billing_start &&
    (i.billing_start<=Date.now()/1000+60 || i.billing_start===testPaidThrough);
}

export function paidTerms(invoices:Invoice[],mandate:string,amount:number,test:boolean) {
    const paid:Invoice[]=[];
    // Razorpay's test dashboard can charge the next period before its start.
    // Only chain contiguous periods from this mandate's verified paid invoices.
    let paidThrough:number|undefined;
    for(const invoice of [...invoices].sort((a,b)=>a.billing_end-b.billing_end)){
      if(!paidInvoice(invoice,mandate,amount,paidThrough)) continue;
      paid.push(invoice);
      if(test) paidThrough=invoice.billing_end;
    }
    return paid;
}

export class Renewals {
  constructor(private db:DataSource, private config:()=>{keyId:string;client:RazorpayClient},
    private features:Record<string,string[]>) {}

  async latest(tenant:string):Promise<Mandate|undefined> {
    const [row]=await this.db.query(`SELECT * FROM ${table} WHERE tenant_id=$1 AND mandate_id IS NOT NULL
      ORDER BY created_at DESC LIMIT 1`,[tenant]);
    return row;
  }

  async assertUnlocked(tenant:string) {
    const [row]=await this.db.query(`SELECT id FROM ${table} WHERE tenant_id=$1 AND state='recurring'`,[tenant]);
    if(row) throw new BadRequestException('Stop auto-renewal before changing your plan.');
  }

  async start(tenant:string,outlet:string,sub:{id:string;planCode:string;expiresAt:Date|null;isTest:boolean},
    plan:string,cycle:string,amount:number) {
    const {keyId,client}=this.config();
    if(!process.env.SAAS_RAZORPAY_WEBHOOK_SECRET) throw new ServiceUnavailableException('Configure the subscription webhook first');
    if(sub.planCode!=='free' && (sub.planCode!==plan || !sub.expiresAt || sub.isTest!==keyId.startsWith('rzp_test_')))
      throw new BadRequestException('Choose your current plan or wait for expiry.');
    const existing=await this.latest(tenant);
    if(existing?.state==='recurring') {
      if(existing.mandate_status==='created' && existing.plan_code===plan && existing.billing_cycle===cycle &&
        existing.key_id===keyId && existing.amount_paise===amount)
        return {subscriptionId:existing.mandate_id,keyId,amount};
      throw new BadRequestException('Refresh your existing renewal before starting another.');
    }
    const start=sub.expiresAt?Math.floor(sub.expiresAt.getTime()/1000):undefined;
    if(start && start<Date.now()/1000+120) throw new BadRequestException('Wait until the current term ends.');
    const [pending]=await this.db.query(`SELECT id FROM ${table} WHERE tenant_id=$1 AND state='created'`,[tenant]);
    if(pending) await this.db.query(`UPDATE ${table} SET state='superseded' WHERE id=$1 AND state='created'`,[pending.id]);
    const [attempt]=await this.db.query(`INSERT INTO ${table}(tenant_id,outlet_id,subscription_id,plan_code,billing_cycle,amount_paise,key_id,state)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'recurring') ON CONFLICT DO NOTHING RETURNING id`,
      [tenant,outlet,sub.id,plan,cycle,amount,keyId]);
    if(!attempt) throw new BadRequestException('A checkout is already in progress.');
    try {
      const [last]=await this.db.query(`SELECT provider_plan FROM ${table} WHERE key_id=$1 AND plan_code=$2 AND billing_cycle=$3 AND amount_paise=$4 AND provider_plan IS NOT NULL LIMIT 1`,[keyId,plan,cycle,amount]);
      const price=last?.provider_plan || (await client.subscriptionRequest<{id:string}>('/plans',{
        period:cycle,interval:1,item:{name:'MyOwnResto '+plan+' '+cycle,amount,currency:'INR'}
      })).id;
      if(!/^plan_[a-zA-Z0-9]+$/.test(price)) throw new BadRequestException('Invalid provider plan');
      const remote=await client.subscriptionRequest<Remote>('/subscriptions',{
        plan_id:price,total_count:cycle==='monthly'?120:10,quantity:1,customer_notify:true,
        start_at:start,expire_by:Math.min(start || Infinity,Math.floor(Date.now()/1000)+86400),notes:{attempt:attempt.id}
      });
      if(!/^sub_[a-zA-Z0-9]+$/.test(remote.id) || remote.plan_id!==price) throw new BadRequestException('Invalid mandate');
      await this.db.query(`UPDATE ${table} SET mandate_id=$1,provider_plan=$2,mandate_status='created',checked_at=now() WHERE id=$3`,[remote.id,price,attempt.id]);
      return {subscriptionId:remote.id,keyId,amount};
    } catch(error) {
      await this.db.query(`UPDATE ${table} SET state='failed' WHERE id=$1 AND mandate_id IS NULL`,[attempt.id]);
      throw error;
    }
  }

  async action(tenant:string,action:string,body:{paymentId?:string;signature?:string;subscriptionId?:string}) {
    const m=await this.latest(tenant);
    if(!m || body.subscriptionId!==m.mandate_id) throw new BadRequestException('Refresh your subscription');
    if(action==='verify') {
      if(!/^pay_[a-zA-Z0-9]+$/.test(body.paymentId||'')) throw new BadRequestException('Missing payment');
      verifyRazorpayWebhook(Buffer.from(body.paymentId+'|'+m.mandate_id),body.signature||'',process.env.SAAS_RAZORPAY_KEY_SECRET||'');
    }
    return this.sync(m,action==='cancel');
  }

  async webhook(id:string) {
    if(!id) return {ignored:true};
    const [m]=await this.db.query(`SELECT * FROM ${table} WHERE mandate_id=$1`,[id]);
    if(!m) return {ignored:true};
    await this.sync(m);
    return {received:true};
  }

  async reconcile() {
    // An interrupted create has no checkout ID to authorise. Never age out an authorised mandate.
    await this.db.query(`UPDATE ${table} SET state='failed' WHERE state='recurring' AND mandate_id IS NULL
      AND created_at<now()-interval '5 minutes'`);
    const rows=await this.db.query(`WITH claimed AS (UPDATE ${table} SET checked_at=now() WHERE id IN (
      SELECT id FROM ${table} WHERE state='recurring' AND mandate_id IS NOT NULL AND key_id=$1
      AND (checked_at IS NULL OR checked_at<now()-interval '6 hours' OR
      (next_charge<=now() AND checked_at<now()-interval '5 minutes') OR
      (mandate_status='created' AND created_at>now()-interval '10 minutes' AND checked_at<now()-interval '1 minute'))
      ORDER BY checked_at NULLS FIRST LIMIT 10 FOR UPDATE SKIP LOCKED) RETURNING *) SELECT * FROM claimed`,[process.env.SAAS_RAZORPAY_KEY_ID]);
    for(const row of rows) await this.sync(row).catch(()=>logger.warn('Could not reconcile mandate '+row.id));
  }

  async sync(m:Mandate,cancel=false) {
    const {keyId,client}=this.config();
    if(keyId!==m.key_id) throw new BadRequestException('Payment account changed. Contact support.');
    const path='/subscriptions/'+m.mandate_id;
    const remote=await client.subscriptionRequest<Remote>(path+(cancel?'/cancel':''),cancel?{cancel_at_cycle_end:false}:undefined);
    if(remote.id!==m.mandate_id || remote.plan_id!==m.provider_plan || (cancel && remote.status!=='cancelled'))
      throw new BadRequestException('Check the subscription in Razorpay.');
    const closed=terminal.includes(remote.status);
    const invoices:Invoice[]=[];
    for(let skip=0;skip<200;skip+=100) {
      const page=await client.subscriptionRequest<{items:Invoice[]}>('/invoices?subscription_id='+m.mandate_id+'&count=100&skip='+skip);
      invoices.push(...page.items);
      if(page.items.length<100) break;
    }
    const test=keyId.startsWith('rzp_test_');
    const paid=paidTerms(invoices,m.mandate_id,m.amount_paise,test);
    await this.db.transaction(async tx=>{
      const [locked]=await tx.query(`SELECT * FROM ${table} WHERE id=$1 FOR UPDATE`,[m.id]);
      if(locked.state!=='recurring') return;
      const [sub]=await tx.query('SELECT * FROM subscriptions WHERE id=$1 AND tenant_id=$2 FOR UPDATE',[m.subscription_id,m.tenant_id]);
      const next=closed || ['halted','paused'].includes(remote.status)?null:remote.charge_at;
      await tx.query(`UPDATE ${table} SET mandate_status=$1,next_charge=to_timestamp($2),checked_at=now(),
        state=$3,updated_at=now() WHERE id=$4`,[remote.status,next,closed?remote.status:'recurring',m.id]);
      const seen=paid.length ? await tx.query(`SELECT razorpay_payment_id FROM ${table}
        WHERE razorpay_payment_id=ANY($1::varchar[])`,[paid.map(i=>i.payment_id)]) : [];
      const recorded=new Set(seen.map((r:{razorpay_payment_id:string})=>r.razorpay_payment_id));
      for(const i of paid) {
        if(recorded.has(i.payment_id)) continue;
        const review=test && sub.status==='active' && !sub.is_test && sub.plan_code!=='free' && (!sub.expires_at || sub.expires_at>new Date());
        const [receipt]=await tx.query(`INSERT INTO ${table}(tenant_id,outlet_id,subscription_id,plan_code,billing_cycle,amount_paise,key_id,
          razorpay_order_id,razorpay_payment_id,state) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING RETURNING id`,
          [m.tenant_id,m.outlet_id,m.subscription_id,m.plan_code,m.billing_cycle,m.amount_paise,keyId,i.order_id,i.payment_id,review?'review':'paid']);
        if(!receipt || review) continue;
        recorded.add(i.payment_id);
        await recordPayment(tx,{tenant:m.tenant_id,outlet:m.outlet_id,subscription:m.subscription_id,plan:m.plan_code,
          cycle:m.billing_cycle,amount:m.amount_paise,test,payment:i.payment_id,mandate:m.mandate_id,attemptId:receipt.id});
        await tx.query(`UPDATE subscriptions SET plan_code=$1,billing_cycle=$2,status='active',is_test=$3,entitlements=$4,
          starts_at=CASE WHEN to_timestamp($5)>now() THEN starts_at ELSE to_timestamp($5) END,
          expires_at=to_timestamp($6),cancelled_at=NULL,updated_at=now()
          WHERE id=$7 AND (status IN ('trial','pending') OR plan_code='free' OR expires_at IS NULL OR expires_at<to_timestamp($6)) AND to_timestamp($6)>now()`,
          [m.plan_code,m.billing_cycle,test,JSON.stringify(this.features[(await tx.query('SELECT base_tier FROM saas_prices WHERE plan_code=$1',[m.plan_code]))[0].base_tier]),i.billing_start,i.billing_end,m.subscription_id]);
      }
      await tx.query('UPDATE subscriptions SET renews_at=to_timestamp($1) WHERE id=$2',[next,m.subscription_id]);
    });
    return {status:remote.status};
  }
}
