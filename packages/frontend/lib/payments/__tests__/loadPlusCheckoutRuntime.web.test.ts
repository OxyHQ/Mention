import { loadPlusCheckoutRuntime } from '../loadPlusCheckoutRuntime.web';

jest.mock('../plusCheckoutRuntime', () => ({ randomUUID: () => 'id-1' }));

it("loads the Plus checkout's runtime on demand", async () => {
  const runtime = await loadPlusCheckoutRuntime();
  expect(runtime.randomUUID()).toBe('id-1');
});
