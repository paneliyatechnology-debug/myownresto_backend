import {ForbiddenException} from '@nestjs/common';
import type {Repository} from 'typeorm';
import type {AuthenticatedUser} from '../auth/decorators/auth.decorators';
import type {OrderEntity} from '../orders/entities/order.entity';

export async function recentInvoices(repo:Repository<OrderEntity>,actor:AuthenticatedUser,q:string){
  const text=q.toLowerCase().replace(/[૦-૯]/g,c=>String(c.charCodeAt(0)-0xae6)).replace(/\s+/g,' ');
  if(!/(?:\binvoices?\b|\bbills?\b|ઇન્વોઇસ|બિલ)/.test(text))return;
  const match=/^(?:(?:please|create|generate|download|show|me|get|print|give|the|my|pdf|mane|મને) )*(?:last|latest|recent|chella|chhella|છેલ્લા|છેલ્લાં) (?:(\d+|one|two|three|four|five) )?(?:(?:settled|sales|orders?|order's|na|ni|nu|ઓર્ડર|ઓર્ડરના|ના|ની) )*(?:invoices?|bills?|ઇન્વોઇસ|બિલ)(?: pdf)?(?: please| aapo| આપો| બનાવો| banavo| kro)?$/.exec(text);
  if(!match)return;
  if(!actor.features?.includes('orders')||!actor.permissions.includes('settle_bill')||!actor.permissions.includes('view_reports'))
    throw new ForbiddenException('Order history and billing permissions required.');
  const count=match[1]?Number(match[1])||['','one','two','three','four','five'].indexOf(match[1]):1;
  if(count<1||count>10)return {intent:'invoices',answer:'Choose 1 to 10 bills at a time.'};
  const invoices=await repo.find({
    where:{tenantId:actor.tenantId,outletId:actor.outletId,paymentMode:'live',status:'settled'},
    select:['id','outletId','orderNumber','createdAt','orderType','status','subtotalPaise','discountPaise',
      'serviceChargePaise','deliveryChargePaise','cgstPaise','sgstPaise','gstPaise','roundOffPaise','totalPaise','paidPaise'],
    order:{createdAt:'DESC',id:'DESC'},take:count,
  });
  const answer=/[\u0a80-\u0aff]/.test(q)
    ? (invoices.length?'ચૂકવેલા ઓર્ડરનાં બિલ · '+invoices.length+' · નવા પહેલા':'ચૂકવેલ બિલ મળ્યું નથી.')
    : (invoices.length?'Download '+invoices.length+' settled sales '+(invoices.length===1?'bill':'bills')+' · newest orders first':'No settled sales bills found.');
  return {intent:'invoices',answer,invoices};
}
