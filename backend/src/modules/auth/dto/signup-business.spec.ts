import { validateSync } from 'class-validator';
import { SignupDto } from './auth.dto';

describe('Business type at signup', () => {
  it.each(['shop', 'food_truck', 'cafe', 'cloud_kitchen', 'dine_in', 'qsr', 'bakery', 'other', undefined, null, 'invalid'])('validates %s', outletType => {
    const dto = Object.assign(new SignupDto(), {
      planCode:'pro',billingCycle:'monthly',expectedAmount:49900,trialDays:7,
      businessName: 'Test', ownerName: 'Owner', ownerPhone: '+919876543210',
      outletName: 'Main', outletCode: 'A', ownerPin: '3456', outletType,
    });
    const errors = validateSync(dto).map(e => e.property);
    expect(errors).toEqual(outletType === null || outletType === 'invalid' ? ['outletType'] : []);
  });
});
