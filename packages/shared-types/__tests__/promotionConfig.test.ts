import { expect, test } from 'bun:test';
import { MtnConfig } from '../src/mtn/config';

test('paid promotion is disabled for Mention', () => {
  expect(MtnConfig.promotion.enabled).toBe(false);
});
