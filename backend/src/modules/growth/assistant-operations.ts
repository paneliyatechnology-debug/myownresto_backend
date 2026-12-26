import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type {AuthenticatedUser} from '../auth/decorators/auth.decorators';
import type {Repository} from 'typeorm';
import type {OrderEntity} from '../orders/entities/order.entity';

const stock = `SELECT i.name,i.unit,i.reorder_level,i.cost_per_unit_paise,
 coalesce(sum(m.delta_qty),0) balance,count(m.id) movements
 FROM ingredients i LEFT JOIN stock_movements m ON m.ingredient_id=i.id
 AND m.tenant_id=i.tenant_id AND m.outlet_id=i.outlet_id
 WHERE i.tenant_id=$1 AND i.outlet_id=$2 AND i.is_active
 GROUP BY i.id HAVING coalesce(sum(m.delta_qty),0)<=i.reorder_level
 ORDER BY coalesce(sum(m.delta_qty),0)-i.reorder_level ASC,i.name LIMIT 20`;

const money=(n:number)=>'₹'+(n/100).toFixed(2);
export type OrderDraftLine={
  itemId:string;
  name:string;
  quantity:number;
  unitPricePaise:number;
  gstRate:number;
  gstMode:'inclusive'|'exclusive';
};
export type OrderDraft={
  outletId:string;
  items:OrderDraftLine[];
  estimatedTotalPaise:number;
};
type Reply={intent:string;answer:string;draft?:boolean;suggestions?:string[];orderDraft?:OrderDraft;proposal?:never};

export async function operations(repo:Repository<OrderEntity>,actor:AuthenticatedUser,q:string,start:Date,now:Date):Promise<Reply|undefined>{
  const scope=[actor.tenantId,actor.outletId];
  function allow(feature:string,permission:string){
    if(!actor.features?.includes(feature)||!actor.permissions.includes(permission))
      throw new ForbiddenException('Your role or plan cannot use this tool.');
  }
  const rows=(sql:string,...args:unknown[])=>repo.query(sql,[...scope,...args]);
  const gu=/[\u0a80-\u0aff]/.test(q);
  if(/^(shift briefing|shift summary|shift report|શિફ્ટ રિપોર્ટ|શિફ્ટ સારાંશ)$/i.test(q)){
    allow('reports','view_reports');
    const [r]=await rows(`SELECT count(*) FILTER(WHERE status='settled' AND created_at>=$3) bills,
      coalesce(sum(total_paise) FILTER(WHERE status='settled' AND created_at>=$3),0) sales,
      count(*) FILTER(WHERE status IN ('open','kot_sent','billed')) running,
      count(*) FILTER(WHERE status='billed') billed FROM orders
      WHERE tenant_id=$1 AND outlet_id=$2 AND payment_mode='live' AND created_at<$4
      AND (created_at>=$3 OR status IN ('open','kot_sent','billed'))`,start,now);
    return {intent:'briefing',answer:[
      gu?'આજે · IST':'Today · IST',money(Number(r.sales))+' · '+r.bills+(gu?' ચૂકવેલ બિલ':' settled bills'),
      r.running+(gu?' ચાલુ ઓર્ડર · બિલ તૈયાર ':' running now · billed ')+r.billed].join('\n')};
  }
  if(/^(late kots?|service delays|kitchen delays|moda kot|મોડા ઓર્ડર)$/i.test(q)){
    allow('kds','update_kds');
    const list=await rows(`SELECT k.kot_number,k.kitchen_station,
      floor(extract(epoch from ($3::timestamptz-k.created_at))/60) mins
      FROM kots k JOIN orders o ON o.id=k.order_id AND o.tenant_id=k.tenant_id AND o.outlet_id=k.outlet_id
      WHERE k.tenant_id=$1 AND k.outlet_id=$2 AND k.payment_mode='live' AND o.payment_mode='live'
      AND o.status IN ('open','kot_sent','billed') AND NOT k.is_void_kot AND k.status IN ('new','preparing')
      AND k.created_at <= $3::timestamptz-interval '15 minutes' ORDER BY k.created_at LIMIT 15`,now);
    return {intent:'delays',answer:[gu?'૧૫ મિનિટથી બાકી':'Waiting 15+ minutes · oldest 15',
      ...list.map((k:any)=>k.kot_number+' · '+k.kitchen_station+' · '+k.mins+' min'),...(!list.length?['0']:[])].join('\n')};
  }
  const seats=/^(?:seat|table for|bethak|બેઠક) (\d{1,2})$/i.exec(q);
  if(seats){
    allow('tables','manage_bookings');
    allow('bookings','manage_bookings');
    if(!Number(seats[1]))throw new BadRequestException('Enter 1–99 guests.');
    const list=await rows(`SELECT t.code,t.capacity FROM tables t WHERE t.tenant_id=$1 AND t.outlet_id=$2
      AND t.status='free' AND t.active_order_id IS NULL AND t.merged_into_table_id IS NULL AND t.capacity>=$3
      AND NOT EXISTS (SELECT 1 FROM reservations r WHERE r.tenant_id=t.tenant_id AND r.outlet_id=t.outlet_id
      AND (r.table_id=t.id OR r.table_id IS NULL) AND r.status NOT IN ('cancelled','no_show','completed')
      AND r.reserved_at<$4::timestamptz+interval '90 minutes'
      AND r.reserved_at+r.expected_duration_minutes*interval '1 minute'>$4)
      AND NOT EXISTS (SELECT 1 FROM waitlist_entries w WHERE w.tenant_id=t.tenant_id AND w.outlet_id=t.outlet_id AND w.assigned_table_id=t.id AND w.status='notified')
      ORDER BY t.capacity,t.code LIMIT 3`,Number(seats[1]),now);
    return {intent:'seating',answer:[gu?'આગામી ૯૦ મિનિટ · બુકિંગ કર્યું નથી':'Next 90 min · suggestions only',
      ...list.map((t:any)=>t.code+' · '+t.capacity+(gu?' બેઠક':' seats')),...(!list.length?[gu?'ખાલી ટેબલ નથી':'No matching table']:[])].join('\n')};
  }
  async function draft(intent:string,lines:string[]):Promise<Reply>{
    const [outlet]=await rows('SELECT name FROM outlets WHERE tenant_id=$1 AND id=$2');
    return {intent,draft:true,answer:['DRAFT · '+outlet.name,...lines,'Review in the relevant module. Nothing submitted.'].join('\n')};
  }
  const supplier=/^(supplier request|purchase draft|ખરીદી યાદી)$/i.test(q);
  if(supplier||/^(low stock|stock alerts|ocho stock|ઓછો સ્ટોક)$/i.test(q)){
    allow('inventory','manage_stock');
    const list=await rows(stock);
    if(!list.length)return {intent:'stock',answer:gu?'ઓછો સ્ટોક નથી':'No active ingredients at or below reorder level.'};
    const lines=list.map((i:any)=>{
      const need=Number((i.reorder_level-Number(i.balance)).toFixed(6));
      const label=i.name+' · '+Number(i.balance)+' '+i.unit+' / '+i.reorder_level+' '+i.unit;
      if(!Number(i.movements))return label+' · count first';
      if(!supplier)return label;
      return label+(need>0?' · request '+need+' '+i.unit+(i.cost_per_unit_paise?' ≈ '+money(Math.round(need*i.cost_per_unit_paise)):' · price unknown'):' · review quantity');
    });
    return supplier?draft('supplier',['To reorder level · first 20 · tax excluded',...lines]):
      {intent:'stock',answer:[gu?'સ્ટોક / મર્યાદા · ૨૦ સુધી':'Stock / reorder level · up to 20',...lines].join('\n')};
  }
  const task=/^task (.{1,180})$/i.exec(q);
  if(task){
    allow('staff','manage_staff');
    return draft('task',['Staff task · unassigned',task[1]]);
  }
  const recipe=/^recipe (.+)$/i.exec(q);
  if(recipe && !/^recipe example$/i.test(q)){
    allow('inventory','manage_stock');
    const list=await rows(`SELECT m.name,r.items FROM items m LEFT JOIN recipes r ON r.item_id=m.id
      AND r.tenant_id=m.tenant_id AND r.outlet_id=m.outlet_id WHERE m.tenant_id=$1 AND m.outlet_id=$2
      AND lower(m.name)=lower($3) AND m.deleted_at IS NULL LIMIT 2`,recipe[1]);
    if(list.length!==1||!list[0].items?.length)return {intent:'recipe',answer:'Check the exact dish name and saved recipe in Inventory.'};
    const lines=await rows(`SELECT i.name,i.unit,i.cost_per_unit_paise,l.qty FROM
      jsonb_to_recordset($3::jsonb) AS l(id uuid,qty numeric)
      LEFT JOIN ingredients i ON i.id=l.id AND i.tenant_id=$1 AND i.outlet_id=$2 LIMIT 51`,
      JSON.stringify(list[0].items.map((i:any)=>({id:i.ingredientId,qty:i.quantity}))));
    if(lines.length>50)return {intent:'recipe',answer:'Open the complete recipe in Inventory.'};
    return draft('recipe',[list[0].name+' · per portion',...lines.map((i:any)=>
      (i.name??'Archived')+' × '+i.qty+' '+(i.unit??'')+' · '+(i.cost_per_unit_paise?money(Math.round(i.qty*i.cost_per_unit_paise)):'cost unknown'))]);
  }
  async function menuChoices(reason:string,recipeOnly=false):Promise<Reply>{
    const options=await rows(`SELECT min(m.name) name FROM items m
      WHERE m.tenant_id=$1 AND m.outlet_id=$2 AND m.deleted_at IS NULL
      AND m.name NOT LIKE '%,%' AND length(m.name)<=120
      GROUP BY lower(m.name) HAVING count(*)=1 AND bool_and(m.is_available)
      AND (NOT $3::boolean OR bool_and(EXISTS (SELECT 1 FROM recipes r WHERE r.tenant_id=m.tenant_id
        AND r.outlet_id=m.outlet_id AND r.item_id=m.id AND jsonb_array_length(r.items)>0)))
      ORDER BY min(m.sort_order),min(m.name) LIMIT 6`,recipeOnly);
    const names=options.map((i:{name:string})=>i.name);
    const suggestions:string[]=recipeOnly?names.map((name:string)=>'Recipe '+name):
      names.map((name:string)=>'Order 1 '+name);
    if(!recipeOnly&&names.length>1)suggestions.unshift('Order 2 '+names[0]+', 1 '+names[1]);
    return {intent:recipeOnly?'recipe':'order',suggestions,answer:reason+'\n'+
      (names.length?'Available here: '+names.join(' · '):'No matching active items.')+'\nNothing submitted.'};
  }
  if(/^recipe example$/i.test(q)){
    allow('inventory','manage_stock');
    return menuChoices('Choose a saved recipe.',true);
  }
  if(/^order /i.test(q)){
    allow('pos','create_order');
    if(/^order example$/i.test(q))return menuChoices('Choose a draft and edit quantities before sending.');
    const parts=q.slice(6).split(',').map(s=>/^([1-9]\d?)\s+(.+)$/.exec(s.trim()));
    if(parts.length>10||parts.some(p=>!p))return menuChoices('Use Order followed by quantity and item name, up to 10 lines.');
    const names=parts.map(p=>p![2]);
    const items=await rows(`SELECT id,name,base_price_paise,discounted_price_paise,gst_rate,gst_mode,is_available,dine_in_available
      FROM items WHERE tenant_id=$1 AND outlet_id=$2 AND deleted_at IS NULL
      AND lower(name) IN (SELECT lower(x) FROM unnest($3::text[]) x) LIMIT 11`,names);
    const issues:string[]=[];
    for(const name of names){
      const found=items.filter((i:{name:string})=>i.name.toLowerCase()===name.toLowerCase());
      if(!found.length)issues.push(name+' · not on this menu');
      else if(found.length>1)issues.push(name+' · multiple matches');
      else if(!found[0].is_available)issues.push(name+' · currently unavailable');
      else if(found[0].dine_in_available===false)issues.push(name+' · unavailable for dine-in');
    }
    if(issues.length)return menuChoices(issues.join('\n'));
    let total=0;
    const lines:string[]=[];
    const merged=new Map<string,OrderDraftLine>();
    let hasAllIds=true;
    for(const part of parts){
      const match=items.filter((i:any)=>i.name.toLowerCase()===part![2].toLowerCase());
      const i=match[0],qty=Number(part![1]),price=i.discounted_price_paise??i.base_price_paise;
      const gstRate=Number(i.gst_rate??0),gstMode:OrderDraftLine['gstMode']=i.gst_mode==='inclusive'?'inclusive':'exclusive';
      const base=qty*price,inclusive=gstMode==='inclusive';
      const tax=Math.round(base*gstRate/(inclusive?100+gstRate:100));
      total+=base+(inclusive?0:tax);
      lines.push(i.name+' × '+qty+' @ '+money(price)+' · GST '+money(tax)+(inclusive?' included':' extra'));
      if(typeof i.id!=='string'||!i.id){hasAllIds=false;continue;}
      const prev=merged.get(i.id);
      if(prev){
        if(prev.quantity+qty>99)return menuChoices('Keep each item quantity at 99 or less.');
        prev.quantity+=qty;
      }else{
        merged.set(i.id,{itemId:i.id,name:i.name,quantity:qty,unitPricePaise:Number(price),gstRate,gstMode});
      }
    }
    const result=await draft('order',[...lines,'Estimate '+money(total)+' before extras and rounding. '+(hasAllIds?'Select a table to create the order and send KOT.':'Check stock and options in POS.')]);
    if(!hasAllIds||!merged.size)return result;
    return {...result,orderDraft:{outletId:actor.outletId,items:[...merged.values()],estimatedTotalPaise:total}};
  }
}
