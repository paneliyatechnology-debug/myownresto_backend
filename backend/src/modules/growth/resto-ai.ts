import {dishSubject,dishSales} from './dish-sales';
import {operations} from './assistant-operations';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/decorators/auth.decorators';
import type { Repository } from 'typeorm';
import type { OrderEntity } from '../orders/entities/order.entity';

// A small nearest-example classifier. The only output is a registered read intent.
// Write proposals deliberately use a stricter, explicit command grammar below.
const examples = {
  sales: ['summary','sales','how are sales','how much did we sell','sales report','total sales','aaj nu vechan','ketlu vechan thayu','sales ketlu thayu','વેચાણ','કેટલું વેચાણ થયું','કેટલા બિલ બન્યા','how many bills','સેલ્સ'],
  average: ['average bill','average ticket','avg ticket','average order value','સરેરાશ બિલ','સરેરાશ વેચાણ','sarerash bill'],
  discounts: ['discount','discounts','discount ketlu aapyu','ડિસ્કાઉન્ટ','કેટલું ડિસ્કાઉન્ટ આપ્યું','છૂટ'],
  voids: ['void','cancelled orders','void bills','cancel bills','ketla bill cancel thaya','રદ થયેલા બિલ','કેટલા બિલ રદ થયા','કેન્સલ ઓર્ડર'],
  dishes: ['top dishes','best sellers','best selling items','top items','most popular dishes','kai item vadhu vechai','sauthi vadhu vechati item','સૌથી વધુ વેચાતી વાનગીઓ','ટોપ આઇટમ','સૌથી વધુ શું વેચાયું'],
  running: ['open orders','running orders','pending bills','chalu order','ચાલુ ઓર્ડર','બાકી બિલ','કેટલા ઓર્ડર ચાલુ છે'],
  tables: ['free tables','available tables','which tables are free','khali table','kaya table khali che','ખાલી ટેબલ','કયા ટેબલ ખાલી છે'],
};
type Intent = keyof typeof examples;
function vector(text:string) {
  const result=new Set<string>();
  for(const word of text.split(/\s+/)){
    const padded=' '+word+' ';
    for(let i=0;i<padded.length-2;i++)result.add(padded.slice(i,i+3));
  }
  return result;
}
const index=(Object.keys(examples) as Intent[]).flatMap(intent=>
  examples[intent].map(sample=>({intent,terms:vector(sample)})));
export function classify(text:string) {
  const input=vector(text);
  const scores=new Map<Intent,number>();
  for(const {intent,terms} of index){
    let overlap=0;
    for(const term of terms)if(input.has(term))overlap++;
    const score=overlap/Math.sqrt(input.size*terms.size);
    if(score>(scores.get(intent)??0))scores.set(intent,score);
  }
  const [best,next]=[...scores].sort((a,b)=>b[1]-a[1]);
  return best && best[1]>=0.54 && best[1]-(next?.[1]??0)>0.08 ? best[0] : 'help';
}

const day=86400000;
export function reportWindow(now:Date,period:'today'|'yesterday'|'week'|'all'){
  const offset=330*60000;
  const midnight=Math.floor((now.getTime()+offset)/day)*day-offset;
  const start=period==='all'?null:new Date(midnight-(period==='week'?6:period==='yesterday'?1:0)*day);
  return [start,period==='yesterday'?new Date(midnight):now] as const;
}

export async function answerQuestion(repo:Repository<OrderEntity>,actor:AuthenticatedUser,input:string,now=new Date()){
  if(typeof input!=='string'||!input.trim()||input.length>300)throw new BadRequestException('Enter a question of up to 300 characters.');
  const q=input.trim().normalize('NFC').replace(/[?!.]+$/,'').trim();
  const gu=/[\u0A80-\u0AFF]/.test(q);
  const say=(en:string,gj:string)=>gu?gj:en;
  const scope=[actor.tenantId,actor.outletId];
  const requireFeature=(...features:string[])=>{
    if(!features.some(f=>actor.features?.includes(f)))throw new ForbiddenException('This feature is unavailable for your role or plan.');
  };
  const result=await operations(repo,actor,q,reportWindow(now,"today")[0]!,now);
  if(result)return result;
  const command=/^(enable|disable)\s+(.+)$/i.exec(q) || (() => {
    const m=/^(.+?)\s+(બંધ|ચાલુ|bandh|chalu)\s+(?:કરો|કર|karo|kar|kro)$/i.exec(q);
    return m?['',/^(બંધ|bandh)$/i.test(m[2])?'disable':'enable',m[1]]:null;
  })();
  if(command){
    requireFeature('menu');
    if(!actor.permissions.includes('edit_menu'))throw new ForbiddenException('Menu editing permission required.');
    const available=command[1].toLowerCase()==='enable';
    const matches=await repo.query('SELECT id,name,is_available FROM items WHERE tenant_id=$1 AND outlet_id=$2 AND deleted_at IS NULL AND lower(name)=lower($3) LIMIT 2',[...scope,command[2].trim()]);
    if(matches.length!==1)return {intent:'menu',answer:say('Use one exact, unique menu item name. Nothing changed.','મેનુમાંથી એક અનન્ય વાનગીનું ચોક્કસ નામ લખો. ફેરફાર થયો નથી.')};
    const item=matches[0];
    const label=available?say('available','ચાલુ'):say('unavailable','બંધ');
    if(item.is_available===available)return {intent:'menu',answer:say(item.name+' is already '+label+'.',item.name+' પહેલેથી '+label+' છે.')};
    return {intent:'menu',answer:say('Set '+item.name+' to '+label+'? No change yet.',item.name+' '+label+' કરવી છે? હજુ ફેરફાર થયો નથી.'),
      proposal:{id:item.id,name:item.name,isAvailable:available,outletId:actor.outletId}};
  }
  const help={intent:'help',answer:say('Try “Sales today”, “Top dishes last 7 days”, “Free tables” or “Disable <exact dish name>”. No changes made.','“આજનું વેચાણ”, “છેલ્લા 7 દિવસની ટોપ આઇટમ”, “ખાલી ટેબલ” કે “વાનગીનું નામ બંધ કરો” લખો. કોઈ ફેરફાર થયો નથી.')};
  const text=q.toLowerCase();
  const period=/yesterday|ગઈકાલ|ગઇકાલ|gaikale|gai kale/.test(text)?'yesterday':/last (?:7|seven) days|છેલ્લા [૭7] દિવસ|chella 7 divas/.test(text)?'week':/all time|overall|કુલ સમય/.test(text)?'all':'today';
  const subject=text.replace(/\b(today['’]?s?|yesterday|last (?:7|seven) days|overall|all time|aaje|aaj|nu|gaikale|gai kale|chella 7 divas|please|show me)\b|(?:આજ|ગઈકાલ|ગઇકાલ|છેલ્લા [૭7] દિવસ)(?:નું|ના|ની|ે)?|કુલ સમય/g,' ').trim();
  if(/tomorrow|month|year|week|refund|delete|disable|enable|settle|પાછલા|મહિન|કાલે|રિફંડ/.test(subject))return help;
  const known=Object.values(examples).some(group=>group.includes(subject));
  const dish=known?undefined:dishSubject(subject);
  if(dish){
    requireFeature('reports');
    const dateLabel={today:say('Today','આજે'),yesterday:say('Yesterday','ગઈકાલે'),week:say('Last 7 days','છેલ્લા 7 દિવસ'),all:say('All time','બધા દિવસ')}[period];
    return dishSales(repo,[...scope,...reportWindow(now,period)],dish,dateLabel+' · IST',gu);
  }
  if(/\d/.test(subject))return help;
  const intent=classify(subject);
  if(intent==='help')return help;
  if(intent==='tables'||intent==='running'){
    if(period!=='today')return help;
    if(intent==='tables'){
      requireFeature('tables','pos');
      const rows=await repo.query("SELECT code FROM tables WHERE tenant_id=$1 AND outlet_id=$2 AND status='free' AND active_order_id IS NULL AND merged_into_table_id IS NULL ORDER BY code LIMIT 51",scope);
      return {intent,answer:say('Free tables now','હાલ ખાલી ટેબલ')+' · '+(rows.slice(0,50).map((r:{code:string})=>r.code).join(', ')||'0')+(rows.length>50?' …':'')};
    }
    requireFeature('orders','pos');
    const [row]=await repo.query("SELECT count(*) n FROM orders WHERE tenant_id=$1 AND outlet_id=$2 AND payment_mode='live' AND status IN ('open','kot_sent','billed')",scope);
    return {intent,answer:say('Running orders now','હાલ ચાલુ ઓર્ડર')+' · '+row.n};
  }
  requireFeature('reports');
  const range=reportWindow(now,period);
  const label={today:say('Today','આજે'),yesterday:say('Yesterday','ગઈકાલે'),week:say('Last 7 days','છેલ્લા 7 દિવસ'),all:say('All time','બધા દિવસ')}[period]+' · IST';
  const where="o.tenant_id=$1 AND o.outlet_id=$2 AND o.payment_mode='live' AND ($3::timestamptz IS NULL OR o.created_at >= $3) AND o.created_at < $4";
  const args=[...scope,...range];
  if(intent==='dishes'){
    const rows=await repo.query("SELECT i.item_name, sum(i.quantity) qty FROM orders o JOIN order_items i ON i.order_id=o.id AND i.tenant_id=o.tenant_id AND i.outlet_id=o.outlet_id WHERE "+where+" AND o.status='settled' AND NOT i.is_voided GROUP BY i.item_name ORDER BY qty DESC,i.item_name LIMIT 5",args);
    return {intent,answer:[label+' · '+say('Top dishes sold','સૌથી વધુ વેચાતી વાનગીઓ'),...rows.map((r:{item_name:string;qty:string})=>r.item_name+' × '+r.qty),...(!rows.length?[say('No settled sales','વેચાણ નથી')]:[])].join('\n')};
  }
  const [row]=await repo.query("SELECT count(*) FILTER (WHERE status='settled') bills,count(*) FILTER (WHERE status='void') voids,sum(total_paise) FILTER (WHERE status='settled') sales,sum(discount_paise) FILTER (WHERE status='settled') discount FROM orders o WHERE "+where,args);
  const money=(paise:number)=>'₹'+(paise/100).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
  const facts={sales:say('Gross sales','કુલ વેચાણ')+' '+money(Number(row.sales))+' · '+row.bills+say(' settled bills',' ચૂકવેલ બિલ'),
    average:Number(row.bills)?say('Average bill','સરેરાશ બિલ')+' '+money(Number(row.sales)/Number(row.bills)):say('No settled bills','ચૂકવેલ બિલ નથી'),
    discounts:say('Bill discounts','બિલ ડિસ્કાઉન્ટ')+' '+money(Number(row.discount)),voids:say('Voided bills','રદ થયેલા બિલ')+' · '+row.voids};
  return {intent,answer:label+'\n'+facts[intent]};
}
