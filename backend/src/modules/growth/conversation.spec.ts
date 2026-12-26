import {converse} from './conversation';
import {scanDocument} from './scan';
const actor:any={tenantId:'a',outletId:'b',features:['reports'],permissions:['view_reports']};
const at=new Date('2026-12-26T08:00:00Z');
const query=jest.fn();
beforeEach(()=>query.mockReset());
it('replays a dish subject within the current outlet and previous IST day',async()=>{
 query.mockResolvedValue([{name:'Gulab Jamun (2 pcs)',qty:'3',bills:'2'}]);
 const first=await converse({query} as any,actor,'Aaje gulabjamun ketla sell thaya',null,at);
 expect(first.topic).toBe('Sales of Gulab Jamun (2 pcs)');
 const next=await converse({query} as any,actor,'અને ગઈકાલે?',first.topic,at);
 expect(next.answer).toContain('6 નંગ');
 expect(query.mock.calls[1][1]).toEqual(['a','b',new Date('2026-12-24T18:30Z'),new Date('2026-12-25T18:30Z')]);
});
it('does not replay arbitrary commands',async()=>{
 await converse({query} as any,actor,'Yesterday','Disable Naan',at);
 expect(query).not.toHaveBeenCalled();
});
it('calculates day over day change with one scoped query',async()=>{
 query.mockResolvedValue([{current_sales:'25000',prior_sales:'20000'}]);
 expect((await converse({query} as any,actor,'Compare sales',null,at)).answer).toContain('+₹50.00 (25.0%)');
 expect(query).toHaveBeenCalledTimes(1);
});
it('does not divide by zero',async()=>{
 query.mockResolvedValue([{current_sales:'25000',prior_sales:'0'}]);
 expect((await converse({query} as any,actor,'Compare sales',null,at)).answer).not.toContain('%');
});
it('rejects other document formats',async()=>{
 await expect(scanDocument(Buffer.from('Disable Naan'))).rejects.toThrow('Choose a PDF');
});
it.each([['આજની આવક કેટલી છે','sales'],['કઈ વાનગી વધારે વેચાય છે','dishes'],['How are you','greeting']])('routes %s correctly',async(q,intent)=>{
 query.mockResolvedValue([{sales:123,bills:1}]);
 expect((await converse({query} as any,actor,q,null,at)).intent).toBe(intent);
});
it.each(['create last 3 order invoice','last three invoices','છેલ્લા ૩ ઓર્ડરના બિલ આપો'])('requests scoped bill copies for %s',async q=>{
 const find=jest.fn().mockResolvedValue([{orderNumber:'ORD-12'}]);
 const r=await converse({find} as any,{...actor,features:['orders'],permissions:['view_reports','settle_bill']},q,null,at);
 expect(r.intent).toBe('invoices');
 expect(find.mock.calls[0][0]).toMatchObject({take:3,where:{tenantId:'a',outletId:'b',paymentMode:'live',status:'settled'},order:{createdAt:'DESC',id:'DESC'}});
});
it('refuses invoice requests without settlement access',async()=>{
 await expect(converse({query} as any,actor,'create last 3 order invoice',null,at)).rejects.toThrow('billing permissions');
});
