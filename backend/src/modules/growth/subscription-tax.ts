import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { DataSource, EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../auth/decorators/auth.decorators';

export const states: Record<string,string> = {
  '01':'Jammu and Kashmir','02':'Himachal Pradesh','03':'Punjab','04':'Chandigarh',
  '05':'Uttarakhand','06':'Haryana','07':'Delhi','08':'Rajasthan','09':'Uttar Pradesh',
  '10':'Bihar','11':'Sikkim','12':'Arunachal Pradesh','13':'Nagaland','14':'Manipur',
  '15':'Mizoram','16':'Tripura','17':'Meghalaya','18':'Assam','19':'West Bengal',
  '20':'Jharkhand','21':'Odisha','22':'Chhattisgarh','23':'Madhya Pradesh','24':'Gujarat',
  '26':'Dadra and Nagar Haveli and Daman and Diu','27':'Maharashtra','29':'Karnataka',
  '30':'Goa','31':'Lakshadweep','32':'Kerala','33':'Tamil Nadu','34':'Puducherry',
  '35':'Andaman and Nicobar Islands','36':'Telangana','37':'Andhra Pradesh','38':'Ladakh'
};

export function validGstin(value:string) {
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/.test(value) || !states[value.slice(0,2)]) return false;
  let sum=0;
  for (let i=0;i<14;i++){
    const n=parseInt(value[i],36)*(1+i%2);
    sum+=Math.floor(n/36)+n%36;
  }
  return (36-sum%36)%36===parseInt(value[14],36);
}

type Buyer = {name:string; address:string; gstin:string; state:string};
function complete(b:Buyer) {
  return !!(b.name && b.address && /^\d{2}$/.test(b.state) && states[b.state]
    && (!b.gstin || (validGstin(b.gstin) && b.gstin.startsWith(b.state))));
}
function configured(p:any) {
  return !!(p?.name && p.address && validGstin(p.gstin) && /^\d{4,8}$/.test(p.sac)
    && Number.isInteger(p.rate) && p.rate>0 && p.rate<=10000);
}

export async function billingProfile(db:Pick<DataSource,'query'>, user:AuthenticatedUser, input?:Buyer) {
  if(user.roleName!=='owner') throw new ForbiddenException('Owner access required');
  if(input!==undefined){
    if(!input || ['name','address','gstin','state'].some(key=>typeof input[key as keyof Buyer]!=='string'))
      throw new BadRequestException('Complete the billing details.');
    const b={name:input.name.trim(),address:input.address.trim(),state:input.state,gstin:input.gstin.trim().toUpperCase()};
    if(!complete(b) || b.name.length>160 || b.address.length>240)
      throw new BadRequestException('Check name, address, GSTIN checksum and billing state.');
    await db.query(`INSERT INTO subscription_buyers(tenant_id,name,address,gstin,state) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(tenant_id) DO UPDATE SET name=$2,address=$3,gstin=$4,state=$5`,
      [user.tenantId,b.name,b.address,b.gstin,b.state]);
  }
  const [row]=await db.query(`SELECT coalesce(b.name,t.business_name) AS name,
    coalesce(b.address,o.address,'') AS address, coalesce(b.gstin,nullif(t.gstin,''),o.gstin,'') AS gstin,
    b.state, b.tenant_id IS NOT NULL AS saved,
    (SELECT profile - 'logo' FROM saas_invoice_profiles ORDER BY revision DESC LIMIT 1) AS issuer
    FROM tenants t LEFT JOIN outlets o ON o.id=$2 AND o.tenant_id=t.id
    LEFT JOIN subscription_buyers b ON b.tenant_id=t.id WHERE t.id=$1`,[user.tenantId,user.outletId]);
  const {issuer,...buyer}=row;
  return {buyer:{...buyer,state:buyer.state || buyer.gstin.slice(0,2)}, states, supplierReady:configured(issuer)};
}

// Inclusive prices and tax amounts are integer paise. Rates are basis points.
export function splitTax(total:number, rate:number, origin:string, destination:string) {
  const net=Math.round(total*10000/(10000+rate));
  const tax=total-net;
  const parts=origin!==destination ? [{label:'IGST',rate,value:tax}] : [
    {label:'CGST',rate:rate/2,value:Math.floor(tax/2)},
    {label:['04','26','31','35','38'].includes(origin)?'UTGST':'SGST',rate:rate/2,value:Math.ceil(tax/2)}
  ];
  return {net,parts,origin:origin+' - '+states[origin],place:destination+' - '+states[destination]};
}

export function invoiceSeries(date:Date,test:boolean) {
  const local=new Date(date.getTime()+330*60000);
  const year=local.getUTCFullYear()-(local.getUTCMonth()<3?1:0);
  return (test?'T':'S')+String(year).slice(-2)+String(year+1).slice(-2);
}

type Payment = {tenant:string; outlet:string; subscription:string; plan:string; cycle:string; amount:number;
  test:boolean; payment:string; attemptId:string; mandate?:string};

// Always called within the same transaction as the locked checkout or recurring charge.
export async function recordPayment(tx:Pick<EntityManager,'query'>, p:Payment) {
  const [snapshot]=await tx.query(`SELECT coalesce(b.name,t.business_name) AS business, price.display_name AS name,
    coalesce(b.gstin,nullif(t.gstin,''),o.gstin,'') AS "buyerGstin",coalesce(b.address,o.address,'') AS "buyerAddress",
    b.state, i.revision AS issuer, i.profile - 'logo' AS profile, now() AS issued
    FROM tenants t JOIN saas_prices price ON price.plan_code=$2
    LEFT JOIN outlets o ON o.tenant_id=t.id AND o.id=$3
    LEFT JOIN subscription_buyers b ON b.tenant_id=t.id
    LEFT JOIN (SELECT revision,profile FROM saas_invoice_profiles ORDER BY revision DESC LIMIT 1) i ON true
    WHERE t.id=$1`,[p.tenant,p.plan,p.outlet]);
  const {profile,issued,state,...labels}=snapshot;
  const buyer={name:labels.business,gstin:labels.buyerGstin,address:labels.buyerAddress,state:state||labels.buyerGstin.slice(0,2)};
  let tax;
  if(configured(profile) && complete(buyer)){
    const series=invoiceSeries(issued,p.test);
    const [counter]=await tx.query(`INSERT INTO subscription_series AS s(series,last_number) VALUES($1,1)
      ON CONFLICT(series) DO UPDATE SET last_number=s.last_number+1 RETURNING last_number`,[series]);
    tax={number:series+'/'+String(counter.last_number).padStart(8,'0'),
      ...splitTax(p.amount,profile.rate,profile.gstin.slice(0,2),buyer.state)};
  }
  const payload={...labels,tax,plan:p.plan,cycle:p.cycle,attemptId:p.attemptId,mandate:p.mandate};
  await tx.query(`INSERT INTO subscription_payments(tenant_id,subscription_id,provider,provider_payment_id,amount_paise,status,payload)
    VALUES($1,$2,$3,$4,$5,'captured',$6)`,[p.tenant,p.subscription,p.test?'razorpay_test':'razorpay',p.payment,p.amount,JSON.stringify(payload)]);
}
