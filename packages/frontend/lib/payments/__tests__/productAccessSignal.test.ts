import { PRODUCT_ACCESS_CHANGED_EVENT } from '../productAccessSignal';

it('names the Oxy socket signal the checkout outcome refresh listens for', () => {
  expect(PRODUCT_ACCESS_CHANGED_EVENT).toBe('product_access_changed');
});
