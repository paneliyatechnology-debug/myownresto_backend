import {answerQuestion, reportWindow} from './resto-ai';
import {ForbiddenException} from '@nestjs/common';
const actor:any={tenantId:'tenant',outletId:'outlet',permissions:['edit_menu'],features:['menu','reports','tables','orders']};
const now=new Date('2026-12-25T18:30:01Z');
const query=jest.fn();
const ask=(text:string,user=actor)=>answerQuestion({query} as any,user,text,now);
beforeEach(()=>query.mockReset().mockResolvedValue([{sales:12345,bills:2,discount:50,voids:1}]));
it.each(['આજનું વેચાણ','Aaje ketlu vechan thayu?','How are sales today?','summary'])('reads a scoped live answer for %s',async q=>{
  expect((await ask(q)).answer).toContain('₹123.45');
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0][0]).toContain("payment_mode='live'");
  expect(query.mock.calls[0][1]).toEqual(['tenant','outlet',new Date('2026-12-25T18:30:00Z'),now]);
});
it('uses a half-open IST window',()=>{
  expect(reportWindow(now,'yesterday')).toEqual([new Date('2026-12-24T18:30Z'),new Date('2026-12-25T18:30Z')]);
});
it.each(['Delete all bills','sales last month','tomorrow sales','xyz','refund ₹150','pay everyone'])('declines %s without querying',async q=>{
  expect((await ask(q)).intent).toBe('help');
  expect(query).not.toHaveBeenCalled();
});
it.each(['Disable Paneer Tikka','Paneer Tikka બંધ કરો','Paneer Tikka bandh kro'])('only previews %s',async q=>{
  query.mockResolvedValue([{id:'a',is_available:true,name:'Paneer Tikka'}]);
  expect((await ask(q)).proposal).toEqual({id:'a',name:'Paneer Tikka',isAvailable:false,outletId:'outlet'});
  expect(query.mock.calls[0][0]).toMatch(/^SELECT/);
  expect(query.mock.calls[0][1]).toEqual(['tenant','outlet','Paneer Tikka']);
});
it('never guesses a dish or gives a restricted preview',async()=>{
  query.mockResolvedValue([{},{}]);
  expect((await ask('Enable Dosa')).proposal).toBeUndefined();
  await expect(ask('Enable Dosa',{...actor,permissions:[]})).rejects.toThrow(ForbiddenException);
  await expect(ask('Sales',{...actor,features:['ai']})).rejects.toThrow(ForbiddenException);
  expect(query).toHaveBeenCalledTimes(1);
});
it.each(['Top dishes last 7 days','Free tables','Running orders','Average bill yesterday','Discounts today','Void bills today'])('supports %s',async q=>{
 expect((await ask(q)).intent).not.toBe('help');
 expect(query.mock.calls[0][1].slice(0,2)).toEqual(['tenant','outlet']);
});

const supervisor={...actor,features:['reports','kds','inventory','staff','tables','bookings','pos'],permissions:['view_reports','manage_stock','create_order','manage_staff','manage_bookings','update_kds']};
it.each(['Seat 4','Late KOTs','Shift briefing','Supplier request','Low stock','Task check stock','Order 2 Dosa','Recipe Dosa'])('rejects restricted %s',async q=>{
  await expect(ask(q,actor)).rejects.toThrow(ForbiddenException);
  expect(query).not.toHaveBeenCalled();
});
it('excludes booked and notified tables',async()=>{
  query.mockResolvedValue([{code:'T3',capacity:4}]);
  expect((await ask('Seat 4',supervisor)).answer).toContain('T3');
  expect(query.mock.calls[0][0]).toMatch(/reservations[\s\S]*waitlist_entries/);
  expect(query.mock.calls[0][1]).toEqual(['tenant','outlet',4,now]);
});
it('checks current prices and never writes draft lines',async()=>{
  query.mockResolvedValueOnce([{name:'Dosa',base_price_paise:10000,is_available:true,gst_rate:5,gst_mode:'exclusive'}]).mockResolvedValueOnce([{name:'Main'}]);
  expect((await ask('Order 2 Dosa',supervisor)).answer).toContain('₹210.00');
  for(const [sql,args] of query.mock.calls){
    expect(sql).toMatch(/^SELECT/);
    expect(args.slice(0,2)).toEqual(['tenant','outlet']);
  }
});
it('does not execute instructions in a task',async()=>{
  query.mockResolvedValueOnce([{name:'Main'}]);
  const result=await ask('Task Disable Dosa',supervisor);
  expect(result.intent).toBe('task');
  expect(result.proposal).toBeUndefined();
  expect(query).toHaveBeenCalledTimes(1);
});

const sweets={name:'Gulab Jamun (2 pcs)',qty:'3',bills:'2'};
it.each(['Aaje Gulabjamun ketla sell thaya','How many Gulab Jamun sold today?', 'Gulab Jamun (2 pcs) sales','આજે ગુલાબજામુન કેટલા વેચાયા?'])('answers dish quantities for %s',async q=>{
  query.mockResolvedValueOnce([sweets,{name:'Gulab Jamun Cake',qty:'5',bills:'1'}]);
  const result=await ask(q);
  expect(result.answer).toMatch(/Gulab Jamun \(2 pcs\) · 3 .*6 /);
  expect(query).toHaveBeenCalledTimes(1);
  const [sql,args]=query.mock.calls[0];
  expect(sql).toContain("o.payment_mode='live' AND o.status='settled'");
  expect(sql).toContain('NOT i.is_voided');
  expect(args).toEqual(['tenant','outlet',new Date('2026-12-25T18:30Z'),now]);
});
it('distinguishes known zero from unknown and ambiguous names',async()=>{
  query.mockResolvedValue([{name:'Butter Naan',qty:'0',bills:'0'},{name:'Garlic Naan',qty:'3',bills:'1'}]);
  expect((await ask('Yesterday Butter Naan sales')).answer).toContain('0 servings sold');
  expect((await ask('Naan sales')).answer).toContain('Which dish');
  expect((await ask('Dosa sales')).answer).toContain('No matching dish');
});
it('checks the reports entitlement before looking up a dish',async()=>{
  await expect(ask('Gulabjamun sales',{...actor,features:['pos']})).rejects.toThrow(ForbiddenException);
  expect(query).not.toHaveBeenCalled();
});
it('offers outlet dishes without making silent replacements',async()=>{
 query.mockResolvedValueOnce([]).mockResolvedValueOnce([{name:'Naan'},{name:'Chaas'}]);
 const result=await ask('Order 2 Dosa, 1 Tea',supervisor);
 expect(result.answer).toContain('Dosa · not on this menu');
 expect(result.answer).toContain('Tea · not on this menu');
 expect(result).toMatchObject({suggestions:['Order 2 Naan, 1 Chaas','Order 1 Naan','Order 1 Chaas']});
 expect(query.mock.calls[1][1]).toEqual(['tenant','outlet',false]);
});
