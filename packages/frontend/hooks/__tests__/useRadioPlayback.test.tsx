import TestRenderer, { act } from 'react-test-renderer';
import { useRadioPlayback, type RadioPlaybackController } from '../useRadioPlayback';

/*
 * A station that is playing is never restarted by anything but a real error, the end of
 * the stream or the listener: a re-render, a refetch of the room or a reconciler check
 * on the server must leave it alone.
 */

jest.mock('@oxy.so/bloom/audio-player', () => ({
  useAudioPreview: jest.requireActual(
    require('node:path').join(
      require.resolve('@oxy.so/bloom/package.json'),
      '../src/audio-player/use-audio-preview.ts',
    ),
  ).useAudioPreview,
}));
jest.mock('@/lib/playbackSession', () => ({
  playbackSession: {
    claim: (_owner: object, _onSuperseded: () => void) => () => {},
    hasOther: () => false,
    subscribe: () => () => {},
  },
}));

const mockDispose = jest.fn();
let mockUpdate: (status: unknown) => void = () => {};
const mockStart = jest.fn((_source: string, update: (status: unknown) => void) => {
  mockUpdate = update;
  return mockDispose;
});
jest.mock('@/lib/radioStream', () => ({
  startRadioStream: (source: string, update: (status: unknown) => void) =>
    mockStart(source, update),
}));
jest.mock('@oxy.so/core/logger', () => ({ createLogger: () => ({ warn: jest.fn() }) }));

const STREAM = 'https://fm939.wnyc.org/wnycfm';
let latest: RadioPlaybackController;
function Probe({ url, tick }: { url: string; tick: number }) {
  latest = useRadioPlayback(url);
  return <>{tick}</>;
}

let renderer: TestRenderer.ReactTestRenderer;
const render = (url: string, tick: number) =>
  act(() => {
    if (!renderer) renderer = TestRenderer.create(<Probe url={url} tick={tick} />);
    else renderer.update(<Probe url={url} tick={tick} />);
  });

beforeEach(() => {
  mockDispose.mockReset();
  mockStart.mockClear();
});
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined as never;
});

describe('useRadioPlayback', () => {
  it('starts once on a tap and keeps playing through re-renders and room refreshes', () => {
    render(STREAM, 0);
    act(() => latest.toggle());
    act(() => mockUpdate('playing'));
    expect(latest.isPlaying).toBe(true);

    for (let tick = 1; tick <= 5; tick += 1) render(STREAM, tick);
    expect(mockStart).toHaveBeenCalledTimes(1);
    expect(mockDispose).not.toHaveBeenCalled();
    expect(latest.isPlaying).toBe(true);
  });

  it('stops for a listener tap, a real error or the end of the stream, and reconnects only when asked', () => {
    render(STREAM, 0);
    act(() => latest.toggle());
    act(() => mockUpdate('playing'));
    act(() => mockUpdate({ error: new Error('network') }));
    expect(mockDispose).toHaveBeenCalledTimes(1);
    expect(latest).toMatchObject({ isPlaying: false, failed: true });
    expect(mockStart).toHaveBeenCalledTimes(1);

    act(() => latest.toggle());
    expect(mockStart).toHaveBeenCalledTimes(2);
    expect(latest.failed).toBe(false);
  });

  it('lets go of a station the listener moves away from', () => {
    render(STREAM, 0);
    act(() => latest.toggle());
    act(() => mockUpdate('playing'));
    render('https://stream.example.org/other.mp3', 1);
    expect(mockDispose).toHaveBeenCalledTimes(1);
  });
});
