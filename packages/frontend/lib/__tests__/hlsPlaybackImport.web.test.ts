/** @jest-environment jsdom */
import { URL as NodeURL } from 'node:url';
import { createElement, useLayoutEffect } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import type { VideoPlayer } from 'expo-video';
import type { VideoViewHandle } from '@oxy.so/bloom/video-view';
import { useVideoPlaybackControl } from '@oxy.so/bloom/video-playback';
import { hlsForVideo, useHlsPlayback } from '../hlsPlayback.web';

// The web transform resolves the dynamic import's default export inside a
// promise. Reject it here, before any decoder can be constructed or attached.
const mockDecoderImport = jest.fn();
const mockWarn = jest.fn();
jest.mock('hls.js', () => ({
  __esModule: true,
  get default() {
    return mockDecoderImport();
  },
}));
jest.mock('@oxy.so/core/logger', () => ({
  createLogger: () => ({ warn: (...args: unknown[]) => mockWarn(...args) }),
}));

const stream = 'https://cloud.oxy.so/m1?variant=hls_master';
const original = 'https://cloud.oxy.so/m1';
const mounted = new Set<TestRenderer.ReactTestRenderer>();

beforeAll(() => {
  Object.defineProperty(globalThis, 'URL', { configurable: true, writable: true, value: NodeURL });
  Object.defineProperty(window, 'ManagedMediaSource', {
    configurable: true,
    value: { isTypeSupported: () => true },
  });
});

afterEach(async () => {
  await act(async () => {
    for (const renderer of mounted) renderer.unmount();
    mounted.clear();
  });
  mockDecoderImport.mockReset();
  mockWarn.mockReset();
});

async function mount(loading: boolean, fallback?: string, paused = true) {
  const element = document.createElement('video');
  element.play = jest.fn(() => Promise.resolve());
  element.onerror = jest.fn();
  Object.defineProperty(element, 'paused', { value: paused });
  const player = {
    play: jest.fn(),
    pause: jest.fn(),
    addListener: jest.fn(() => ({ remove: jest.fn() })),
  } as unknown as VideoPlayer;
  const viewRef = { current: null };
  const handle = { nativeRef: { current: element } } as unknown as VideoViewHandle;
  function Probe(props: { loading: boolean; fallback?: string }) {
    useVideoPlaybackControl(player, !paused, props.loading);
    const { ref } = useHlsPlayback(stream, viewRef, player, props.fallback);
    useLayoutEffect(() => {
      ref(handle);
      return () => {
        ref(null);
      };
    }, [ref]);
    return null;
  }
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(createElement(Probe, { loading, fallback }));
  });
  mounted.add(renderer);
  return {
    element,
    update: (next: boolean, url?: string) =>
      act(async () => renderer.update(createElement(Probe, { loading: next, fallback: url }))),
    unmount: () =>
      act(async () => {
        renderer.unmount();
        mounted.delete(renderer);
      }),
  };
}

it.each([
  [new Error('decoder offline'), 'decoder offline'],
  ['chunk unavailable', 'chunk unavailable'],
  [{ status: 503 }, '[object Object]'],
] as const)(
  'falls back on the same playing element when importing HLS rejects with %p',
  async (reason, message) => {
    mockDecoderImport.mockRejectedValueOnce(reason);
    const { element } = await mount(true, original, false);
    expect(mockWarn).toHaveBeenCalledWith('Failed to load the HLS decoder', { reason: message });
    expect(hlsForVideo(element)).toBeUndefined();
    expect(element.src).toBe(original);
    expect(element.onerror).not.toHaveBeenCalled();
    expect(element.play).toHaveBeenCalledTimes(1);
  },
);

it('waits for loading demand and picks the latest original once without starting a paused video', async () => {
  mockDecoderImport.mockRejectedValueOnce('offline');
  const probe = await mount(false, original);
  expect(probe.element.getAttribute('src')).toBeNull();
  const replacement = 'https://cloud.oxy.so/updated';
  await probe.update(true, replacement);
  expect(probe.element.src).toBe(replacement);
  await probe.update(false, original);
  await probe.update(true, original);
  expect(probe.element.src).toBe(replacement);
  expect(probe.element.play).not.toHaveBeenCalled();
});

it('shares an in-flight download but permits the next player to retry after rejection', async () => {
  let reject!: (error: unknown) => void;
  mockDecoderImport.mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  const stale = await mount(true, original);
  const active = await mount(true, original);
  expect(mockDecoderImport).toHaveBeenCalledTimes(1);
  await stale.unmount();
  await act(async () => reject(new Error('download interrupted')));
  expect(stale.element.getAttribute('src')).toBeNull();
  expect(stale.element.onerror).not.toHaveBeenCalled();
  expect(active.element.src).toBe(original);
  expect(mockWarn).toHaveBeenCalledTimes(1);
  mockDecoderImport.mockRejectedValueOnce('still offline');
  const missing = await mount(true);
  expect(mockDecoderImport).toHaveBeenCalledTimes(2);
  expect(missing.element.getAttribute('src')).toBeNull();
  expect(missing.element.play).not.toHaveBeenCalled();
  expect(missing.element.onerror).toHaveBeenCalledTimes(1);
});

it('reports a missing HLS-only decoder once, when the viewer first requests playback', async () => {
  mockDecoderImport.mockRejectedValueOnce('offline');
  const probe = await mount(false);
  expect(probe.element.onerror).not.toHaveBeenCalled();
  await probe.update(true);
  expect(probe.element.onerror).toHaveBeenCalledTimes(1);
  await probe.update(false);
  await probe.update(true);
  expect(probe.element.onerror).toHaveBeenCalledTimes(1);
  expect(probe.element.play).not.toHaveBeenCalled();
});
