import { useLayoutEffect } from 'react';
import { Platform, Text } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import * as ScreenOrientation from 'expo-screen-orientation';
import { VideoFullscreen } from '@oxy.so/bloom/video-controls';
import type { PlaybackControls } from '@/components/common/VideoPlayer';
import { WatchStageProvider, useWatchStage, type WatchStage } from '../watchStage';

jest.mock('expo-screen-orientation', () => ({ OrientationLock: { LANDSCAPE: 2 } }));
jest.mock('@oxy.so/bloom/video-controls', () => ({ VideoFullscreen: 'VideoFullscreen' }));

const controls = {} as PlaybackControls;
const originalPlatform = Platform.OS;
const sessions = new Map<string, WatchStage>();
let tree: ReactTestRenderer | undefined;

function session(id: string) {
  const stage = sessions.get(id);
  if (!stage) throw new Error(`Missing stage for ${id}`);
  return stage;
}

function Player({ id, focused }: { id: string; focused: boolean }) {
  const stage = useWatchStage(focused);
  useLayoutEffect(() => {
    sessions.set(id, stage);
    return () => {
      sessions.delete(id);
    };
  }, [stage, id]);
  const surface = <Text>{id}</Text>;
  return stage.present?.(surface) ?? surface;
}

function show(pathname: string) {
  const content = (
    <WatchStageProvider pathname={pathname}>
      <Player id="first" focused={pathname === '/watch/first'} />
      <Player id="next" focused={pathname === '/watch/next'} />
    </WatchStageProvider>
  );
  act(() => {
    if (tree) tree.update(content);
    else tree = create(content);
  });
  if (!tree) throw new Error('Missing player tree');
  return tree.root;
}

afterEach(() => {
  act(() => tree?.unmount());
  tree = undefined;
  Platform.OS = originalPlatform;
});

it('shares presentation with the next focused player but keeps dimensions tied to its own decoder', () => {
  Platform.OS = 'android';
  const root = show('/watch/first');
  const first = session('first');
  act(() => session('next').change(true, controls));
  expect(root.findByType(VideoFullscreen).props.open).toBe(false);
  act(() => {
    first.onAspectRatio?.(16 / 9);
    first.change(true, controls);
  });
  const dialog = () => root.findByType(VideoFullscreen);
  expect(dialog().props.open).toBe(true);
  expect(dialog().props.aspectRatio).toBe(16 / 9);
  expect(dialog().props.orientation).toBe(ScreenOrientation);
  show('/watch/next');
  expect(session('first').fullscreen).toBe(false);
  expect(dialog().props.open).toBe(true);
  expect(dialog().props.aspectRatio).toBeUndefined();
  act(() => {
    session('next').onAspectRatio?.(9 / 16);
    // Metadata from a previous, now inactive decoder can arrive out of order.
    first.onAspectRatio?.(4 / 3);
  });
  expect(dialog().props.aspectRatio).toBe(9 / 16);
  show('/watch/first');
  expect(dialog().props.aspectRatio).toBe(4 / 3);
  act(() => dialog().props.onClose());
  expect(root.findByType(VideoFullscreen).props.open).toBe(false);
  expect(session('first').fullscreen).toBe(false);
});

it.each(['/watch', '/', '/watch/films'])('clears fullscreen on leaving a video for %s', (path) => {
  Platform.OS = 'ios';
  const root = show('/watch/first');
  act(() => session('first').change(true, controls));
  expect(root.findByType(VideoFullscreen).props.orientation).toBeUndefined();
  show(path);
  show('/watch/next');
  expect(session('next').fullscreen).toBe(false);
  expect(root.findByType(VideoFullscreen).props.open).toBe(false);
});
