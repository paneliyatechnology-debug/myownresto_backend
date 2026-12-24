import { validateSync } from 'class-validator';
import { CreateOutletDto, UpdateOutletDto } from './auth.dto';

describe.each([CreateOutletDto, UpdateOutletDto])('%p business type', Dto => {
  it.each(['shop', 'food_truck', 'qsr', 'dine_in', 'cloud_kitchen', 'bakery', 'cafe', 'other', undefined])('allows %s', outletType => {
    expect(validateSync(Object.assign(new Dto(), { name: 'Shop', code: 'S01', outletType }))).toHaveLength(0);
  });
  it.each(['invalid', null])('rejects %s', outletType => {
    expect(validateSync(Object.assign(new Dto(), { name: 'Shop', code: 'S01', outletType }))).toEqual(
      expect.arrayContaining([expect.objectContaining({ property: 'outletType' })]),
    );
  });
});
