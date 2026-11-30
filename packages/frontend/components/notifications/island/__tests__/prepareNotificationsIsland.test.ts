const mockIslands = { setProps: jest.fn(), prepare: jest.fn() as jest.Mock | undefined };

jest.mock('@/components/Feed/island/islandChannel', () => ({
  get islands() {
    return mockIslands;
  },
}));

import {
  NOTIFICATIONS_ISLAND_KEY,
  prepareNotificationsIsland,
  rememberNotificationsIslandProps,
  resetNotificationsIslandPrepare,
} from '../prepareNotificationsIsland';

beforeEach(() => {
  resetNotificationsIslandPrepare();
  mockIslands.setProps.mockReset();
  mockIslands.prepare = jest.fn();
});

it('does nothing before the screen has drawn the island once', () => {
  prepareNotificationsIsland();
  expect(mockIslands.setProps).not.toHaveBeenCalled();
  expect(mockIslands.prepare).not.toHaveBeenCalled();
});

it('hands the island its last props, then composes it ahead', () => {
  rememberNotificationsIslandProps('{"rows":[1]}');
  rememberNotificationsIslandProps('{"rows":[1,2]}');
  prepareNotificationsIsland();
  expect(mockIslands.setProps).toHaveBeenCalledWith(NOTIFICATIONS_ISLAND_KEY, '{"rows":[1,2]}');
  expect(mockIslands.prepare).toHaveBeenCalledWith(NOTIFICATIONS_ISLAND_KEY, 'NotificationsIsland');
  expect(mockIslands.setProps.mock.invocationCallOrder[0]).toBeLessThan(
    (mockIslands.prepare as jest.Mock).mock.invocationCallOrder[0] ?? 0,
  );
});

it('still sends the props on a native build without prepare', () => {
  mockIslands.prepare = undefined;
  rememberNotificationsIslandProps('{}');
  expect(() => prepareNotificationsIsland()).not.toThrow();
  expect(mockIslands.setProps).toHaveBeenCalledWith(NOTIFICATIONS_ISLAND_KEY, '{}');
});
