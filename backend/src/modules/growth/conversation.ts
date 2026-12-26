import {recentInvoices} from './recent-invoices';
import {fork,ChildProcess} from 'node:child_process';
import {existsSync} from 'node:fs';
import {BadRequestException,ForbiddenException} from '@nestjs/common';
import type {AuthenticatedUser} from '../auth/decorators/auth.decorators';
import type {Repository} from 'typeorm';
import type {OrderEntity} from '../orders/entities/order.entity';
import {answerQuestion,reportWindow} from './resto-ai';

let worker:ChildProcess|undefined;
let counter=0;
const pending=new Map<number,(s:string)=>void>();
function predict(text:string):Promise<string>{
  if(!existsSync('.local-ai/model/onnx/model_quantized.onnx')||pending.size>=8)return Promise.resolve('other');
  if(!worker){
    const child=fork('ai/router.mjs',[],{execArgv:[],env:{PATH:process.env.PATH,HOME:process.env.HOME,OMP_NUM_THREADS:'2'}});
    worker=child;
    child.on('message',({id,intent}:{id:number;intent:string})=>pending.get(id)?.(intent));
    const reset=()=>{
      if(worker!==child)return;
      worker=undefined;
      for(const done of pending.values())done('other');
    };
    child.on('error',reset);
    child.on('exit',reset);
  }
  const child=worker;
  return new Promise(resolve=>{
    const id=++counter;
    const timer=setTimeout(()=>pending.get(id)?.('other'),4500);
    pending.set(id,intent=>{clearTimeout(timer);pending.delete(id);resolve(intent)});
    child.send({id,text},err=>{if(err)pending.get(id)?.('other')});
  });
}

const prompts=new Map(Object.entries({sales:'Sales',average:'Average bill',dishes:'Top dishes',
  discounts:'Discounts',voids:'Void bills',running:'Running orders',tables:'Free tables',
  stock:'Low stock',delays:'Late KOTs',briefing:'Shift briefing'}));
const periods=/^(?:and |what about |ane |અને )?(yesterday|gaikale|ગઈકાલે|ગઇકાલે|today|aaje|આજે|last 7 days|છેલ્લા 7 દિવસ|all time)$/i;
export async function converse(repo:Repository<OrderEntity>,actor:AuthenticatedUser,question:string,topic:unknown,now=new Date()){
  if(typeof question!=='string'||question.length>300||!question.trim())throw new BadRequestException('Ask a question up to 300 characters.');
  const q=question.trim().replace(/[?!.]+$/,'').trim();
  const gu=/[\u0a80-\u0aff]/.test(q);
  const bills=await recentInvoices(repo,actor,q);
  if(bills)return {...bills,topic:undefined};
  const follow=periods.exec(q);
  if(/^(compare|compare sales|sales comparison|compare with yesterday|today vs yesterday|sales today vs yesterday|aaj ane gaikale|આજ અને ગઈકાલનું વેચાણ|વેચાણ સરખાવો)$/i.test(q)){
    if(!actor.features?.includes('reports'))throw new ForbiddenException('Reports required');
    const [start,midnight]=reportWindow(now,'yesterday');
    const [row]=await repo.query(`SELECT coalesce(sum(total_paise) FILTER(WHERE created_at >= $4),0) current_sales,
      coalesce(sum(total_paise) FILTER(WHERE created_at < $4),0) prior_sales FROM orders
      WHERE tenant_id=$1 AND outlet_id=$2 AND created_at >= $3 AND created_at < $5
      AND payment_mode='live' AND status='settled'`,[actor.tenantId,actor.outletId,start,midnight,now]);
    const a=Number(row.current_sales),b=Number(row.prior_sales);
    const money=(v:number)=>'₹'+(v/100).toFixed(2);
    return {intent:'comparison',topic:'Sales',answer:[
      (gu?'આજ સુધીનું વેચાણ':'Sales today so far')+' · '+money(a),
      (gu?'ગઈકાલનો આખો દિવસ':'Yesterday · full day')+' · '+money(b),
      (gu?'તફાવત':'Difference')+' · '+(a>=b?'+':'−')+money(Math.abs(a-b))+(b?' ('+((a-b)*100/b).toFixed(1)+'%)':''),
      'IST · '+(gu?'ચૂકવેલ બિલ':'Settled bills by creation date')].join('\n')};
  }
  // Only carry a report subject across turns. Never replay a write or an uploaded document.
  if(/^(hello|hi|hey|how are you|કેમ છો|નમસ્તે|kem cho)$/i.test(q))
    return {intent:'greeting',answer:gu?'નમસ્તે! વેચાણ, ઓર્ડર કે સ્ટોક વિશે શું જાણવું છે?':'Hi! What would you like to check about sales, orders or stock?',topic:undefined};
  let input=q;
  const when=/yesterday|gaikale|ગઈકાલ|ગઇકાલ/i.test(q)?(gu?' ગઈકાલે':' yesterday'):/last 7 days|છેલ્લા 7 દિવસ/i.test(q)?(gu?' છેલ્લા 7 દિવસ':' last 7 days'):'';
  const unsupported=/tomorrow|month|year|last week|મહિન|વર્ષ|આવતીકાલ|(?:19|20)\d{2}/i.test(q);
  if(!unsupported && /^(?:આજની |ગઈકાલની |ગઇકાલની )?(?:આવક|કમાણી|કુલ આવક)(?: કેટલી (?:છે|થઈ|હતી))?$/.test(q))input='વેચાણ'+when;
  if(!unsupported && /કઈ વાનગી (?:વધારે|વધુ|સૌથી વધુ) વેચા/.test(q))input='ટોપ આઇટમ'+when;

  if(follow && typeof topic==='string' && topic.length<=175){
    if(['Sales','Top dishes','Average bill','Discounts','Void bills'].includes(topic))input=topic+' '+follow[1];
    else if(topic.startsWith('Sales of ') && !/[\r\n]/.test(topic))input=topic+' '+follow[1];
  }
  let result=await answerQuestion(repo,actor,input,now);
  if(result.intent==='help' && !/\d|refund|cancel|delete|pay|void|settle|enable|disable|month|year|tomorrow|last week|રદ|ચૂકવ|મહિન|વર્ષ|કાલે|બંધ કરો/i.test(q)){
    const prompt=unsupported?undefined:prompts.get(await predict(q));
    if(prompt){
      result=await answerQuestion(repo,actor,prompt+when,now);
    }
  }
  const subject='subject' in result && typeof result.subject==='string' ? 'Sales of '+result.subject : ['sales','average','dishes','discounts','voids'].includes(result.intent)?prompts.get(result.intent):undefined;
  return {...result,topic:subject};
}
