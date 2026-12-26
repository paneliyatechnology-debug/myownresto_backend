import { StaffAlerts, eligible, validSubscription } from './staff-alerts';
import * as push from 'web-push';

jest.mock('web-push',()=>({sendNotification:jest.fn().mockResolvedValue({})}));

const sub={endpoint:'https://fcm.googleapis.com/fcm/send/device',keys:{auth:'a'.repeat(22),p256dh:'b'.repeat(87)}};
const recipient={userId:'chef',role:'kitchen',grants:[{key:'update_kds',allowed:true}],
  features:['kds'],outlet:'Main',tableCode:'T1',orderNumber:'O1'};

function setup(rows:unknown[]=[]){
  const db={subscribers:[],query:jest.fn().mockResolvedValue(rows)};
  const gateway={staffAlert:jest.fn()};
  const alerts=new StaffAlerts(db as any,gateway as any);
  const event:any={queryRunner:{isTransactionActive:true},metadata:{tableName:'kots'},
    entity:{id:'ticket',tenantId:'hotel',outletId:'branch',orderId:'order',kotNumber:'K1'}};
  return {db,gateway,alerts,event};
}

it('checks both plan and permissions before dispatch',()=>{
  expect(eligible('order','waiter',['orders'],['view_reports'])).toBe(false);
  expect(eligible('order','manager',['orders'],['view_reports'])).toBe(true);
  expect(eligible('kot','kitchen',[],['update_kds'])).toBe(false);
  expect(eligible('kot','manager',['kds'],[])).toBe(false);
  expect(validSubscription(sub)).toBe(true);
  expect(validSubscription({...sub,endpoint:'https://fcm.googleapis.com.example.org/push'})).toBe(false);
});

it('discards rolled back tickets including nested commits',()=>{
  const {db,alerts,event}=setup();
  alerts.afterTransactionStart(event);
  alerts.afterTransactionStart(event);
  alerts.afterInsert(event);
  alerts.afterTransactionCommit(event);
  alerts.afterTransactionRollback(event);
  expect(db.query).not.toHaveBeenCalled();
});

it('notifies once per user and pushes once per device after commit',async()=>{
  const saved=process.env;
  process.env={...saved,VAPID_SUBJECT:'https://example.org',VAPID_PRIVATE_KEY:'test',VAPID_PUBLIC_KEY:'test'};
  try {
    const {alerts,gateway,event}=setup([{...recipient,...sub},{...recipient,...sub,endpoint:sub.endpoint+'2'},
      {...recipient,userId:'restricted',grants:[...recipient.grants,{key:'menu:kds',allowed:false}]}]);
    alerts.afterTransactionStart(event);
    alerts.afterInsert(event);
    expect(gateway.staffAlert).not.toHaveBeenCalled();
    alerts.afterTransactionCommit(event);
    await new Promise(resolve=>setImmediate(resolve));
    expect(gateway.staffAlert).toHaveBeenCalledTimes(1);
    expect(gateway.staffAlert).toHaveBeenCalledWith('hotel','chef',expect.objectContaining({body:'Main · T1 · O1 · K1'}));
    expect(push.sendNotification).toHaveBeenCalledTimes(2);
    expect(push.sendNotification).toHaveBeenCalledWith(expect.anything(),expect.any(String),expect.objectContaining({topic:'ticket'}));
  } finally {process.env=saved;}
});

it('allows waiter ticket updates only with POS access and order permission', () => {
  for (const status of ['ready', 'served', 'recalled'] as const) {
    expect(eligible(status, 'waiter', ['pos'], ['create_order'])).toBe(true);
    expect(eligible(status, 'waiter', [], ['create_order'])).toBe(false);
    expect(eligible(status, 'waiter', ['pos'], [])).toBe(false);
    expect(eligible(status, 'kitchen', ['pos'], ['create_order'])).toBe(false);
  }
});

it('targets one waiter across sessions, scopes by exact ticket and skips void tickets', async () => {
  const waiter = { ...recipient, userId: 'waiter1', role: 'waiter', features: ['pos'], grants: [{key:'create_order', allowed:true}] };
  const { alerts, event, db, gateway } = setup([waiter, waiter, recipient]);
  const ticket = { ...event.entity, status:'ready', updatedAt:new Date(), kitchenStation:'Main' };
  alerts.ticketChanged({ ...ticket, isVoidKot:true });
  expect(db.query).not.toHaveBeenCalled();
  alerts.ticketChanged(ticket);
  await new Promise(resolve => setImmediate(resolve));
  expect(db.query).toHaveBeenCalledWith(expect.any(String), ['hotel','branch',['waiter'],'order','ticket','ready']);
  expect(gateway.staffAlert).toHaveBeenCalledTimes(1);
  expect(gateway.staffAlert).toHaveBeenCalledWith('hotel','waiter1',expect.objectContaining({
    kind:'ready',ticketId:'ticket',body:'Main · T1 · O1 · K1 · Main',
  }));
});

import { StaffPushController } from './staff-alerts';

describe('Device push test', () => {
  const user = {tenantId:'hotel',outletId:'branch',userId:'waiter',sessionId:'session',
    roleName:'waiter',features:['pos'],permissions:['create_order']} as any;
  const env = process.env;
  const query = jest.fn();
  beforeEach(() => {
    process.env = {...env,VAPID_SUBJECT:'https://example.org',VAPID_PRIVATE_KEY:'private',VAPID_PUBLIC_KEY:'public'};
    jest.useFakeTimers();
    jest.clearAllMocks();
    query.mockReset().mockResolvedValue([sub]);
  });
  afterEach(() => { jest.useRealTimers(); process.env=env; });

  it('sends one real push request only after the delay',async()=>{
    const controller=new StaffPushController({query} as any);
    expect(await controller.status(user,sub.endpoint)).toEqual({registered:true,publicKey:'public'});
    await controller.test(user,sub.endpoint);
    await expect(controller.test(user,sub.endpoint)).rejects.toThrow('already scheduled');
    await jest.advanceTimersByTimeAsync(14999);
    expect(push.sendNotification).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(query).toHaveBeenLastCalledWith(expect.any(String),[sub.endpoint,'hotel','branch','waiter','session']);
    expect(push.sendNotification).toHaveBeenCalledTimes(1);
    expect(push.sendNotification).toHaveBeenCalledWith(sub,expect.stringContaining('"kind":"test"'),expect.anything());
  });
  it('rejects unregistered devices and skips logout during countdown',async()=>{
    const controller=new StaffPushController({query} as any);
    query.mockResolvedValueOnce([]);
    await expect(controller.test(user,sub.endpoint)).rejects.toThrow('Reconnect');
    await controller.test(user,sub.endpoint);
    query.mockResolvedValue([]);
    await jest.advanceTimersByTimeAsync(15000);
    expect(push.sendNotification).not.toHaveBeenCalled();
  });
});

describe('Firebase device delivery',()=>{
  const env=process.env;
  const token='token:172'+ 'A'.repeat(150);
  const user={tenantId:'hotel',outletId:'branch',userId:'waiter',sessionId:'session',
    roleName:'waiter',features:['pos'],permissions:['create_order']} as any;
  beforeEach(()=>{
    process.env={...env,FCM_CREDENTIAL_FILE:'unused',FCM_WEB_CONFIG:JSON.stringify({
      projectId:'project',appId:'app',apiKey:'api',messagingSenderId:'sender',privateKey:'never',
    })};
    jest.clearAllMocks();
  });
  afterEach(()=>{process.env=env;jest.restoreAllMocks()});
  it('validates before saving and does not expose the registration token or credentials',async()=>{
    const send=jest.spyOn(require('./firebase-push'),'sendFirebase').mockResolvedValue('ok');
    const query=jest.fn().mockResolvedValue([{endpoint:sub.endpoint,keys:{fcmToken:token}}]);
    const controller=new StaffPushController({query} as any);
    await controller.register(user,{...sub,fcmToken:token});
    expect(send).toHaveBeenCalledWith(token,expect.anything(),true);
    const status=await controller.status(user,sub.endpoint);
    expect(status.registered).toBe(true);
    expect(JSON.stringify(status)).not.toContain(token);
    expect(JSON.stringify(status)).not.toContain('never');
    send.mockRejectedValueOnce(new Error('failed'));
    await expect(controller.register(user,{...sub,fcmToken:token})).rejects.toThrow('verify');
    expect(query).toHaveBeenCalledTimes(2);
  });
  it.each([
    [sub.endpoint,undefined],
    ['https://android.invalid/example','hotel:branch:chef'],
  ])('sends ready once through Firebase for %s',async(endpoint,scope)=>{
    const send=jest.spyOn(require('./firebase-push'),'sendFirebase').mockResolvedValue('ok');
    const {alerts,event}=setup([{...recipient,role:'waiter',features:['pos'],grants:[{key:'create_order',allowed:true}],
      endpoint,keys:{fcmToken:token}}]);
    alerts.ticketChanged({...event.entity,status:'ready',updatedAt:new Date(),kitchenStation:'Main'});
    await new Promise(resolve=>setImmediate(resolve));
    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls[0][1] as Record<string,string>).scope).toBe(scope);
    expect(send).toHaveBeenCalledWith(token,expect.objectContaining({kind:'ready',ticketId:'ticket'}));
    expect(push.sendNotification).not.toHaveBeenCalled();
  });
});

it('excludes the creator on every device and sends new tickets only to kitchen staff', async () => {
  const admin = {...recipient, userId:'owner', role:'owner', features:['orders','kds'],
    grants:[{key:'view_reports',allowed:true},{key:'update_kds',allowed:true}]};
  const manager = {...admin,userId:'manager',role:'manager'};
  const {alerts,event,gateway} = setup([admin,manager,recipient]);
  event.queryRunner.isTransactionActive = false;
  alerts.afterInsert({...event,metadata:{tableName:'orders'},entity:{...event.entity,staffUserId:'owner'}});
  alerts.afterInsert(event);
  await new Promise(resolve=>setImmediate(resolve));
  expect(gateway.staffAlert.mock.calls.map(([,id,message])=>[id,message.kind])).toEqual([
    ['manager','order'],['chef','kot'],
  ]);
});
