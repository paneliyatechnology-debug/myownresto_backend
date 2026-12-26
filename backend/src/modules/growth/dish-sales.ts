import type { Repository } from 'typeorm';
import type { OrderEntity } from '../orders/entities/order.entity';

const saleWords = /\b(?:sell|sold|sale[s]?|selling|vechay[aiu]?|vechai|vechan|vikya|ketl[aiu]|how many|quantity)\b|વેચા|વેચાણ|કેટલ/;
const filler = /^(?:how|many|much|we|i|have|did|do|you|was|were|are|is|the|our|of|for|in|total|units?|servings?|plates?|pieces?|pcs|qty|quantity|sell|sold|sales?|selling|ketl[aiu]|thay[auio]|thya|thai|che|chhe|vechay[aiu]?|vechai|vechan|vikya|na|ni|no|nu|am[ae]|mane|batavo|kaho|કેટલ[ાીું]+|વેચા[યઈ][ાીું]*|વેચાણ|થય[ાીું]+|છે|કુલ|ન[ાીું]+|પ્લેટ|નંગ|બતાવો)$/u;

export function dishSubject(subject:string) {
  const text=subject.replace(/\(\s*\d+\s*pcs?\.?\s*\)/g,m=>m.replace(/\s/g,"")).replace(/\s+/g,' ').trim();
  if(!saleWords.test(text) || /\b(?:best|top|vadhu|sauthi|average|avg|discounts?|void|orders?|bills?|most|popular|compare|vs)\b|વધુ|સરેરાશ|બિલ|ઓર્ડર/.test(text))return;
  const name=text.split(' ').filter(word=>!filler.test(word)).join(' ');
  if(!name || /^(?:item[s]?|dish(?:es)?|food|products?|what|aaj|કેટલું|શું)$/.test(name))return;
  return name;
}

// Keep the full POS label in the answer. A serving may contain several pieces.
const key=(s:string)=>s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu,'');
const portion=/\s*\(\s*(\d+)\s*(?:pcs?\.?|pieces?)\s*\)$/i;
const base=(s:string)=>key(s.replace(portion,''));
const phonetic=(s:string)=>s.replace(/[અઆઇઈઉઊએઓાુૂિીેોગલજબમનપટરકદતસવહયચફશ]/gu,c=>
  ({અ:'a',આ:'a',ઇ:'i',ઈ:'i',ઉ:'u',ઊ:'u',એ:'e',ઓ:'o','ા':'a','ુ':'u','ૂ':'u','િ':'i','ી':'i','ે':'e','ો':'o',
    ગ:'g',લ:'l',જ:'j',બ:'b',મ:'m',ન:'n',પ:'p',ટ:'t',ર:'r',ક:'k',દ:'d',ત:'t',સ:'s',વ:'v',હ:'h',ય:'y',ચ:'ch',ફ:'f',શ:'sh'} as Record<string,string>)[c])
  .replace(/[aeiou]/g,'').replace(/(.)\1+/g,'$1');

type Sale={name:string;qty:string;bills:string};
export async function dishSales(repo:Repository<OrderEntity>,args:unknown[],name:string,label:string,gu:boolean):Promise<{intent:string;answer:string;subject?:string;proposal?:never}>{
  const rows:Sale[]=await repo.query(`WITH sold AS (
    SELECT i.item_name AS name,sum(i.quantity) qty,count(DISTINCT o.id) bills
    FROM orders o JOIN order_items i ON i.order_id=o.id AND i.tenant_id=o.tenant_id AND i.outlet_id=o.outlet_id
    WHERE o.tenant_id=$1 AND o.outlet_id=$2 AND o.payment_mode='live' AND o.status='settled'
      AND ($3::timestamptz IS NULL OR o.created_at >= $3) AND o.created_at < $4 AND NOT i.is_voided
    GROUP BY i.item_name
  ), names AS (
    SELECT name FROM items WHERE tenant_id=$1 AND outlet_id=$2 AND deleted_at IS NULL
    UNION SELECT name FROM sold
  ) SELECT name,coalesce(qty,0) qty,coalesce(bills,0) bills FROM names LEFT JOIN sold USING(name)
    ORDER BY name LIMIT 2001`,args);
  const reply=(answer:string)=>({intent:'dishSales',answer:label+'\n'+answer});
  if(rows.length>2000)return reply('Use the item sales report for this large catalog.');
  const wanted=key(name);
  const exact=rows.filter(r=>key(r.name)===wanted);
  const sized=rows.filter(r=>base(r.name)===wanted);
  const sound=phonetic(wanted);
  const similar=sound.length>=3?rows.filter(r=>phonetic(base(r.name))===sound):[];
  const matches=exact.length?exact:sized.length?sized:similar;
  if(matches.length!==1){
    const options=matches.length?matches:rows.filter(r=>wanted.length>=2 && key(r.name).includes(wanted));
    return reply(options.length?(gu?'કઈ વાનગી? ':'Which dish? ')+options.slice(0,6).map(r=>r.name).join(' / '):
      (gu?'આ નામ મળ્યું નથી. મેનુનું નામ લખો.':'No matching dish. Check the menu spelling.')+' · '+name);
  }
  const row=matches[0], count=Number(row.qty), pcs=portion.exec(row.name);
  const quantity=gu?count+' સર્વિંગ વેચાયાં':count+(count===1?' serving sold':' servings sold');
  const pieces=pcs?' ('+count*Number(pcs[1])+(gu?' નંગ':' pieces')+')':'';
  {return {...reply(row.name+' · '+quantity+pieces+' · '+row.bills+(gu?' ચૂકવેલ બિલ':Number(row.bills)===1?' settled bill':' settled bills')),subject:row.name};}
}
