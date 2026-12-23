import { expect, it } from 'vitest';
import { ICON } from './icons';

it('no part of an icon starts from where the part before it ended', () => {
  // "m21 21" is a place only at the very start; later it is a step, and that part lands outside of the icon.
  expect(Object.entries(ICON).filter(([, d]) => /.m\d/.test(d)).map(([name]) => name)).toEqual([]);
});
