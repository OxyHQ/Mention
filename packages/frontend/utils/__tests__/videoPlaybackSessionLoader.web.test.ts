import * as session from '../videoPlaybackSession';
import {
  loadedVideoPlaybackSession,
  loadVideoPlaybackSession,
} from '../videoPlaybackSessionLoader.web';
import * as native from '../videoPlaybackSessionLoader.native';

jest.mock('@/utils/feedTelemetry', () => ({ reportVideoPlayback: jest.fn() }));

describe('the web playback measurement loader', () => {
  it('has nothing until the one load resolves, then keeps the module', async () => {
    expect(loadedVideoPlaybackSession()).toBeUndefined();
    const first = loadVideoPlaybackSession();
    expect(loadVideoPlaybackSession()).toBe(first);
    const module = await first;
    expect(module.startVideoPlaybackSession).toBe(session.startVideoPlaybackSession);
    expect(loadedVideoPlaybackSession()).toBe(module);
  });
});

describe('the native playback measurement loader', () => {
  it('has the module from the start, with no import()', async () => {
    expect(native.loadedVideoPlaybackSession()?.startVideoPlaybackSession).toBe(
      session.startVideoPlaybackSession,
    );
    await expect(native.loadVideoPlaybackSession()).resolves.toBe(
      native.loadedVideoPlaybackSession(),
    );
  });
});
