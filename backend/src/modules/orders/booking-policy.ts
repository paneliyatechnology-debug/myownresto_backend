import { BadRequestException, ConflictException } from '@nestjs/common';
import type {EntityManager} from 'typeorm';

export interface BookingPolicy {
  slotMinutes:number;
  // Monday first. An empty day is closed. 00:00–00:00 means 24 hours.
  week: Array<Array<{open:string;close:string}>>;
  advance:boolean;
}

export function validatePolicy(policy:BookingPolicy) {
  if (!policy || typeof policy.advance !== 'boolean' || !Number.isInteger(policy.slotMinutes) ||
      policy.slotMinutes < 15 || policy.slotMinutes > 480 ||
      !Array.isArray(policy.week) || policy.week.length !== 7) {
    throw new BadRequestException('Set seven days and a table duration of 15–480 minutes');
  }
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  for (const day of policy.week) {
    if (!Array.isArray(day) || day.length>2 || day.some(s=>!s || typeof s.open!=='string' ||
      typeof s.close!=='string' || !clock.test(s.open) || !clock.test(s.close) ||
      (s.open===s.close && s.open!=='00:00'))) throw new BadRequestException('Check opening and closing times');
  }
  const ranges = intervals(policy);
  if(ranges.some(([a],i)=>i>0 && a<ranges[i-1][1])) throw new BadRequestException('Opening shifts cannot overlap');
  return policy;
}

function minutes(time:string) {
  return Number(time.slice(0,2))*60 + Number(time.slice(3));
}
function intervals(policy:BookingPolicy) {
  const spans:number[][]=[];
  for(let day=-1;day<=7;day++) {
    for(const shift of policy.week[(day+7)%7]) {
      const from=minutes(shift.open), to=minutes(shift.close);
      spans.push([day*1440+from,day*1440+to+(to<=from?1440:0)]);
    }
  }
  return spans.sort((a,b)=>a[0]-b[0]);
}

// Outlet time is IST, independent of the browser and Node process time zones.
export function checkHours(policy:BookingPolicy|null, start:Date, duration:number) {
  if(!policy) return;
  const ist=new Date(start.getTime()+330*60000);
  const at=((ist.getUTCDay()+6)%7)*1440+ist.getUTCHours()*60+ist.getUTCMinutes()+ist.getUTCSeconds()/60;
  let end=at;
  for(const [a,b] of intervals(policy)) {
    if(a<=end && b>end) end=b;
  }
  if(end<=at || end<at+duration) throw new ConflictException('Outside outlet hours. Choose a time that fits before closing (IST).');
}

export async function readPolicy(db: EntityManager, outletId:string):Promise<BookingPolicy|null> {
  const [row] = await db.query('SELECT booking_policy FROM online_menu_settings WHERE outlet_id=$1 FOR SHARE',[outletId]);
  return row?.booking_policy ?? null;
}
