import { kitchenProgress } from './fulfillment';

describe('Online order tracking', () => {
  it.each([
    ['accepted',false,['ready','preparing'],'preparing'],
    ['accepted',false,['ready','served'],'ready'],
    ['accepted',false,['served'],'ready'],
    ['accepted',true,['served'],'completed'],
    ['accepted',true,['preparing'],'preparing'],
    ['ready',true,['preparing','served'],'preparing'],
    ['cancelled',false,['served'],'cancelled'],
    ['pending',false,[],'pending'],
  ] as [string,boolean,string[],string][])('%s, paid %s, KOT %j -> %s', (status,paid,tickets,expected) => {
    expect(kitchenProgress(status,paid,tickets)).toBe(expected);
  });
});
