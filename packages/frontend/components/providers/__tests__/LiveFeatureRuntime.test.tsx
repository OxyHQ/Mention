import type { ReactNode } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { toElement } from '@oxy.so/bloom-language';

import { LiveCreateRoomRuntime, LiveFeatureRuntime } from '../LiveFeatureRuntime.bloom';

/**
 * The live feature chunk: loading it registers LiveKit once, its host binds the SDK's room
 * controller to Mention's runtime controller while mounted, and the create-room sheet gets
 * every prop its caller handed in, inside the live config.
 */

const mockUnbind = jest.fn();
const mockBindRuntime = jest.fn((_controller: unknown) => mockUnbind);
const mockSyraController = { id: 'syra-controller' };
const mockLiveConfig = { apiUrl: 'https://live.example' };
const mockSheet = jest.fn((_props: Record<string, unknown>) => null);
const mockConfigs: unknown[] = [];

jest.mock('@/lib/livekit', () => ({ initLiveKit: jest.fn() }));
jest.mock('@/lib/liveConfig', () => ({
  get liveConfig() {
    return mockLiveConfig;
  },
}));
jest.mock('@/context/LiveRoomContext', () => ({
  liveRoomRuntimeController: { bindRuntime: (controller: unknown) => mockBindRuntime(controller) },
}));
jest.mock('@syra.fm/sdk/live', () => ({
  LiveConfigProvider: ({ config, children }: { config: unknown; children: ReactNode }) => {
    mockConfigs.push(config);
    return children;
  },
  LiveRoomProvider: ({ children }: { children: ReactNode }) => children,
  useLiveRoom: () => mockSyraController,
  CreateRoomSheet: (props: Record<string, unknown>) => mockSheet(props),
}));

beforeEach(() => {
  mockBindRuntime.mockClear();
  mockUnbind.mockClear();
  mockSheet.mockClear();
  mockConfigs.length = 0;
});

it('registers LiveKit once, when the chunk loads', () => {
  expect(
    jest.requireMock<{ initLiveKit: jest.Mock }>('@/lib/livekit').initLiveKit,
  ).toHaveBeenCalledTimes(1);
});

it('binds the SDK room controller while mounted and unbinds on unmount', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(toElement(LiveFeatureRuntime()));
  });
  expect(mockConfigs).toContain(mockLiveConfig);
  expect(mockBindRuntime).toHaveBeenCalledTimes(1);
  expect(mockBindRuntime).toHaveBeenCalledWith(mockSyraController);
  expect(mockUnbind).not.toHaveBeenCalled();

  act(() => renderer.unmount());
  expect(mockUnbind).toHaveBeenCalledTimes(1);
});

it('hands the create-room sheet every prop, inside the live config', () => {
  const onClose = jest.fn();
  const onRoomCreated = jest.fn();
  const onFormStateChange = jest.fn();
  act(() => {
    TestRenderer.create(
      toElement(
        LiveCreateRoomRuntime({
          props: { onClose, onRoomCreated, onFormStateChange, mode: 'embed', hideFooter: true },
        }),
      ),
    );
  });
  expect(mockConfigs).toContain(mockLiveConfig);
  expect(mockSheet).toHaveBeenCalled();
  expect(mockSheet.mock.calls[0][0]).toMatchObject({
    onClose,
    onRoomCreated,
    onFormStateChange,
    mode: 'embed',
    hideFooter: true,
  });
});
