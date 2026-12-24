import {checkHours,validatePolicy,BookingPolicy} from './booking-policy';
const rules:BookingPolicy={advance:false,slotMinutes:60,week:[
  [{open:'10:00',close:'14:00'},{open:'18:00',close:'23:00'}],[],[],[],[],[],[{open:'22:00',close:'02:00'}]
]};
describe('Outlet hours IST',()=>{
  it.each([
    ['2027-01-04T04:30Z',60,true],['2027-01-04T07:30Z',60,true],
    ['2027-01-04T07:31Z',60,false],['2027-01-04T08:30Z',0,false],
    ['2027-01-04T12:30Z',0,true],['2027-01-05T12:30Z',0,false],
    ['2027-01-03T19:30Z',60,true],['2027-01-03T20:00Z',60,false],
  ] as const)('%s with %i minutes', (when,duration,allowed)=>{
    const test=()=>checkHours(validatePolicy(rules),new Date(when),duration);
    if(allowed) expect(test).not.toThrow(); else expect(test).toThrow();
  });
  it('rejects overlapping and invalid shifts',()=>{
    expect(()=>validatePolicy({...rules,slotMinutes:0})).toThrow();
    const week=rules.week.slice();
    week[0]=[{open:'01:30',close:'04:30'}];
    expect(()=>validatePolicy({...rules,week})).toThrow();
  });
});
