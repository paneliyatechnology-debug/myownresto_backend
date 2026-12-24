import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { AuthenticatedUser } from '../auth/decorators/auth.decorators';

export async function billingHistory(db: Pick<DataSource,'query'>,user:AuthenticatedUser,view:string,page:string) {
  if(user.roleName!=='owner')throw new ForbiddenException('Owner access required');
  if(!['payments','plans'].includes(view)||typeof page!=='string'||!/^\d{1,6}$/.test(page))
    throw new BadRequestException('Invalid history page');
  const sql=view==='payments'?`
    SELECT a.id,coalesce(r.created_at,a.created_at) AS "date",a.billing_cycle AS cycle,
      coalesce(r.payload->>'name',a.plan_code) AS plan,a.amount_paise AS amount,a.state AS status,
      left(a.key_id,9)='rzp_test_' AS test,r.id AS invoice,r.payload->'tax'->>'number' AS "invoiceNumber",r.provider_payment_id AS payment,
      CASE WHEN r.id IS NOT NULL THEN coalesce(r.payload->>'business',t.business_name) END AS business,
      r.payload ? 'mandate' AS recurring
    FROM subscription_checkout_attempts a JOIN tenants t ON t.id=a.tenant_id
    LEFT JOIN subscription_payments r ON r.tenant_id=a.tenant_id AND r.subscription_id=a.subscription_id
      AND r.provider_payment_id=a.razorpay_payment_id AND a.state='paid' AND r.status='captured'
      AND r.amount_paise=a.amount_paise AND r.currency='INR'
      AND r.provider=CASE WHEN left(a.key_id,9)='rzp_test_' THEN 'razorpay_test' ELSE 'razorpay' END
    WHERE a.tenant_id=$1 AND a.mandate_id IS NULL AND a.state<>'recurring'
    ORDER BY coalesce(r.created_at,a.created_at) DESC,a.id DESC`:`
    SELECT id,created_at AS "date",details->>'plan' AS plan,details->>'cycle' AS cycle,
      details->>'status' AS status,details->>'expires' AS expires,details->'test' AS test,action
    FROM platform_events
    WHERE (details->>'tenant'=$1 AND action IN ('signup','subscription'))
       OR (details->>'id'=$1 AND action IN ('licence','expiry') AND details->>'plan'='free' AND details->>'expires' IS NULL)
    ORDER BY created_at DESC,id DESC`;
  const rows=await db.query(sql+' LIMIT 11 OFFSET $2',[user.tenantId,Number(page)*10]);
  return {items:rows.slice(0,10),more:rows.length>10};
}

// Load the logo only on download. Never apply a new tax rate to an old receipt.
export async function invoiceDetails(db: Pick<DataSource,'query'>, user: AuthenticatedUser, id: string) {
  if(user.roleName !== 'owner') throw new ForbiddenException('Owner access required');
  if(!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
    throw new BadRequestException('Invalid invoice');
  const [row] = await db.query(`
    SELECT r.payload->'tax' AS tax, r.payload->>'buyerGstin' AS "buyerGstin", r.payload->>'buyerAddress' AS "buyerAddress",
      CASE WHEN r.payload->>'issuer' IS NULL THEN
        (SELECT profile - 'rate' FROM saas_invoice_profiles ORDER BY revision LIMIT 1)
      ELSE p.profile END AS issuer
    FROM subscription_payments r
    LEFT JOIN saas_invoice_profiles p ON p.revision=(r.payload->>'issuer')::integer
    WHERE r.tenant_id=$1 AND r.id=$2 AND r.status='captured'`, [user.tenantId,id]);
  if (!row) throw new BadRequestException('Invoice unavailable');
  return row;
}
