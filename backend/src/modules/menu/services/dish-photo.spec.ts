import { matchesDishTitle, dishSearchName } from './dish-photo';

describe('dish photo search', () => {
  it('recognizes common names and requires the complete dish', () => {
    expect(dishSearchName('પાણીપુરી')).toBe('pani puri');
    expect(matchesDishTitle('Panipuri', 'File:Pani_Puri_01.jpg')).toBe(true);
    expect(matchesDishTitle('p', 'File:P.jpg')).toBe(false);
    expect(matchesDishTitle('panipuri', 'File:Chess pieces.jpg')).toBe(false);
    expect(matchesDishTitle('pani puri', 'File:Pani puri stall.jpg')).toBe(false);
    expect(matchesDishTitle('Veg fried rice', 'File:Chicken fried rice.jpg')).toBe(false);
    expect(matchesDishTitle('Dal', 'File:Medal.jpg')).toBe(false);
  });
});
