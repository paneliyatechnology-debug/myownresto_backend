import {BadRequestException, ConflictException, Controller, Headers, Post, Body, Param, Req, Injectable, NotFoundException, Logger} from '@nestjs/common';
import {DataSource} from 'typeorm';
import {Public} from '../auth/decorators/auth.decorators';
import {RazorpayAccountService} from '../payments/razorpay-account.service';
import {RazorpayClient, verifyRazorpayWebhook} from '../payments/razorpay.client';

@Injectable()
export class AdvancePayments {
  constructor(private db:DataSource, private accounts:RazorpayAccountService) {}
  private timer?: NodeJS.Timeout;

  onModuleInit() {
    const expire = () => this.db.query(`
      WITH expired AS (
        UPDATE online_orders SET online_status='payment_failed', payment_status='failed', updated_at=now()
        WHERE payment_deadline<=now() AND online_status='awaiting_payment' RETURNING id
      ) UPDATE reservations SET status='cancelled' WHERE online_order_id IN (SELECT id FROM expired)
    `).catch(()=>Logger.error('Unable to release expired payment holds'));
    void expire();
    this.timer=setInterval(expire,30000);
    this.timer.unref();
  }
  onModuleDestroy(){clearInterval(this.timer);}

  async start(id:string, token:string) {
    if(!token || typeof token!=='string') throw new BadRequestException('Tracking token required');
    return this.db.transaction(async manager=>{
      const [o]=await manager.query(`SELECT id,tenant_id,outlet_id,total_paise,payment_mode FROM online_orders
        WHERE order_id=$1 AND tracking_token=$2 AND online_status='awaiting_payment'
        AND payment_method='online_gateway' AND payment_deadline>now() AND scheduled_at IS NOT NULL FOR UPDATE`,[id,token]);
      if(!o) throw new ConflictException('Booking not payable. Refresh tracking.');
      const {client,keyId,mode}=await this.accounts.resolveEnabledClient(o.tenant_id,o.outlet_id);
      if(mode!==o.payment_mode) throw new ConflictException('Gateway changed. Contact the outlet.');
      const [stored]=await manager.query('SELECT * FROM booking_payments WHERE online_id=$1',[o.id]);
      if(stored && (keyId!==stored.key_id || stored.amount!==o.total_paise)) throw new ConflictException('Payment configuration changed');
      const order=stored ? {id:stored.provider_order,currency:'INR',amount:stored.amount} : await client.createOrder(o.total_paise,o.id);
      if(!/^order_[a-zA-Z0-9]+$/.test(order.id)||order.amount!==o.total_paise||order.currency!=='INR') throw new ConflictException('Invalid gateway response');
      if(!stored) await manager.query('INSERT INTO booking_payments(online_id,key_id,provider_order,amount) VALUES($1,$2,$3,$4)',[o.id,keyId,order.id,order.amount]);
      return {keyId,razorpayOrderId:order.id,amount:order.amount,currency:order.currency};
    });
  }

  async verify(id:string, token:string, paymentId:string, signature:string) {
    if(!token || typeof token!=='string' || typeof signature!=='string') throw new BadRequestException('Invalid confirmation');
    const [row]=await this.db.query(`SELECT p.*,o.tenant_id,o.outlet_id FROM booking_payments p JOIN online_orders o ON o.id=p.online_id
      WHERE o.order_id=$1 AND o.tracking_token=$2`,[id,token]);
    if(!row) throw new NotFoundException('Unknown booking');
    const {account,keySecret}=await this.accounts.secrets(row.tenant_id,row.outlet_id,row.key_id);
    if(account.keyId!==row.key_id) throw new ConflictException('Account changed. Contact the outlet.');
    const client=new RazorpayClient(account.keyId,keySecret);
    client.verifyCheckoutSignature(row.provider_order,paymentId,signature);
    return this.capture(row.online_id,client,paymentId,row.provider_order,row.amount);
  }

  async webhook(raw:Buffer, signature:string, body:any) {
    // Also reconcile delayed confirmations after a network failure or manual review.
    if (['refund.created','refund.processed','refund.failed'].includes(body?.event)) {
      const refund=body?.payload?.refund?.entity;
      if(typeof refund?.payment_id!=='string' || typeof refund.id!=='string') return {ignored:true};
      const [row]=await this.db.query(`SELECT p.*,o.tenant_id,o.outlet_id FROM booking_payments p
        JOIN online_orders o ON o.id=p.online_id WHERE p.provider_payment=$1 AND o.online_status='cancelled'
        AND o.payment_status IN ('refund_pending','refund_review') AND o.total_paise=p.amount`,[refund.payment_id]);
      if(!row) return {ignored:true};
      const {account,keySecret,webhookSecret}=await this.accounts.secrets(row.tenant_id,row.outlet_id,row.key_id);
      verifyRazorpayWebhook(raw,signature,webhookSecret);
      if(account.keyId!==row.key_id || !/^rfnd_[a-zA-Z0-9]+$/.test(refund.id)) throw new ConflictException('Unknown refund');
      const result=await new RazorpayClient(account.keyId,keySecret).refundBooking(row.provider_payment,row.amount,row.online_id,refund.id);
      if(result.status==='processed'){
        await this.db.query(`WITH settled AS (
          UPDATE booking_payments SET refund_id=$2,retry_at=NULL,needs_review=false WHERE online_id=$1 RETURNING online_id
        ) UPDATE online_orders SET payment_status='refunded',updated_at=now() WHERE id IN (SELECT online_id FROM settled)
          AND payment_status IN ('refund_pending','refund_review')`,[row.online_id,result.id]);
      }
      return {verified:true};
    }
    const payment=body?.payload?.payment?.entity;
    if(body?.event!=='payment.captured' || typeof payment?.order_id!=='string') return {ignored:true};
    const [row]=await this.db.query(`SELECT p.*,o.tenant_id,o.outlet_id FROM booking_payments p JOIN online_orders o ON o.id=p.online_id
      WHERE p.provider_order=$1`,[payment.order_id]);
    if(!row) return {ignored:true};
    const {account,keySecret,webhookSecret}=await this.accounts.secrets(row.tenant_id,row.outlet_id,row.key_id);
    verifyRazorpayWebhook(raw,signature,webhookSecret);
    if(account.keyId!==row.key_id) throw new ConflictException('Account changed');
    return this.capture(row.online_id,new RazorpayClient(account.keyId,keySecret),payment.id,row.provider_order,row.amount);
  }

  private async capture(id:string,client:RazorpayClient,paymentId:string,providerOrder:string,amount:number){
    const capture=await client.assertCapturedPayment(paymentId,providerOrder,amount);
    return this.db.transaction(async manager=>{
      const [o]=await manager.query(`SELECT o.online_status,o.total_paise,o.payment_deadline<=clock_timestamp() AS expired,
        p.provider_payment,p.needs_review FROM online_orders o JOIN booking_payments p ON p.online_id=o.id
        WHERE o.id=$1 AND p.provider_order=$2 FOR UPDATE OF o,p`,[id,providerOrder]);
      if(!o || o.total_paise!==amount || (o.provider_payment && o.provider_payment!==paymentId)) throw new ConflictException('Conflicting payment');
      if(o.provider_payment) return {verified:true,review:o.needs_review};
      const review = o.expired || o.online_status!=='awaiting_payment';
      await manager.query('UPDATE booking_payments SET provider_payment=$2,method=$3,captured_at=now(),needs_review=$4 WHERE online_id=$1',
        [id,paymentId,capture.method||'unknown',review]);
      await manager.query(`UPDATE online_orders SET payment_status='confirmed',online_status=$2,updated_at=now() WHERE id=$1`,
        [id,review?'payment_failed':'pending']);
      await manager.query('UPDATE reservations SET status=$2,advance_paise=$3 WHERE online_order_id=$1',[id,review?'cancelled':'confirmed',amount]);
      return {verified:true,review};
    });
  }
}

@Controller('api/v1/public')
export class AdvanceController {
  constructor(private payments:AdvancePayments){}
  @Public() @Post('orders/:id/advance')
  start(@Param('id') id:string,@Body('token') token:string){return this.payments.start(id,token);}
  @Public() @Post('orders/:id/advance/verify')
  verify(@Param('id') id:string,@Body() body:{token:string;paymentId:string;signature:string}){
    return this.payments.verify(id,body.token,body.paymentId,body.signature);
  }
  @Public() @Post('booking-webhook')
  webhook(@Req() req:{rawBody:Buffer},@Headers('x-razorpay-signature') signature:string,@Body() body:unknown){
    return this.payments.webhook(req.rawBody,signature,body);
  }
}
