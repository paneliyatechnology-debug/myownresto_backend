import {Injectable,Logger} from '@nestjs/common';
import {DataSource} from 'typeorm';
import {RazorpayAccountService} from '../payments/razorpay-account.service';
import {RazorpayClient} from '../payments/razorpay.client';

@Injectable()
export class BookingRefunds {
  constructor(private db:DataSource, private accounts:RazorpayAccountService){}
  private timer?:NodeJS.Timeout;
  private running=false;

  onModuleInit(){
    this.timer=setInterval(()=>void this.drain(),5000);
    this.timer.unref();
  }
  onModuleDestroy(){ clearInterval(this.timer); }

  // Claim jobs briefly. Never hold a database lock across gateway requests.
  private async drain(){
    if(this.running) return;
    this.running=true;
    try {
      const jobs=await this.db.query(`
        WITH due AS (
          SELECT online_id FROM booking_payments WHERE retry_at<=now()
          ORDER BY retry_at LIMIT 8 FOR UPDATE SKIP LOCKED
        ), claimed AS (
          UPDATE booking_payments p SET retry_at=now()+interval '1 minute',attempts=attempts+1
          FROM due WHERE p.online_id=due.online_id RETURNING p.*
        )
        SELECT c.*,o.tenant_id,o.outlet_id,o.payment_mode FROM claimed c JOIN online_orders o ON o.id=c.online_id
        WHERE o.online_status IN ('cancelled','rejected') AND o.payment_status='refund_pending'
          AND o.total_paise=c.amount AND c.captured_at IS NOT NULL AND NOT c.needs_review
      `);
      await Promise.all(jobs.map(async (job:any)=>{
        try {
          const {account,keySecret}=await this.accounts.secrets(job.tenant_id,job.outlet_id,job.key_id);
          if(account.keyId!==job.key_id || !account.keyId.startsWith('rzp_'+job.payment_mode+'_')) throw Error('Account mismatch');
          const result=await new RazorpayClient(account.keyId,keySecret)
            .refundBooking(job.provider_payment,job.amount,job.online_id,job.refund_id,job.attempts>1);
          await this.finish(job,result.status,result.id);
        } catch {
          Logger.warn('Booking refund requires reconciliation: '+job.online_id);
          if(job.attempts>=8) await this.finish(job,'failed',job.refund_id);
        }
      }));
    } catch { Logger.error('Booking refund queue unavailable'); }
    finally {this.running=false;}
  }
  private async finish(job:{online_id:string;attempts:number}, status:string, refundId:string|null){
    const next=status==='processed'?'refunded':status==='pending'?'refund_pending':'refund_review';
    await this.db.query(`
      WITH updated AS (
        UPDATE booking_payments SET refund_id=$2,needs_review=($3='refund_review'),
          retry_at=CASE WHEN $3='refund_pending' THEN now()+interval '1 minute' ELSE NULL END,
          attempts=0
        WHERE online_id=$1 AND attempts=$4 AND retry_at IS NOT NULL RETURNING online_id
      )
      UPDATE online_orders SET payment_status=$3,updated_at=now()
      WHERE id IN (SELECT online_id FROM updated) AND payment_status='refund_pending'
    `,[job.online_id,refundId,next,job.attempts]);
  }
}
