/** @jest-environment jsdom */
import { setImmediate } from 'node:timers/promises';
import { URL as NodeURL } from 'node:url';
import { startRadioStream } from '../radioStream.web';

const playlist = 'https://station.invalid/live.m3u8?quality=high';
const stream = 'https://station.invalid/live.mp3';
const player = {
  addListener: jest.fn(() => ({ remove: jest.fn() })),
  play: jest.fn(),
  pause: jest.fn(),
  remove: jest.fn(),
};
const mockCreate = jest.fn((_url: string) => player);
jest.mock('expo-audio', () => ({
  setAudioModeAsync: jest.fn(async () => {}),
  createAudioPlayer: (source: string) => mockCreate(source),
}));

const decoder = {
  on: jest.fn(),
  attachMedia: jest.fn(),
  loadSource: jest.fn(),
  destroy: jest.fn(),
};
const Hls = Object.assign(
  jest.fn(() => decoder),
  {
    Events: { ERROR: 'error' },
    isSupported: jest.fn(() => true),
  },
);
// Exercise the app's shared lazy loader, replacing only the external decoder.
const mockImport = jest.fn(() => Hls);
jest.mock('hls.js', () => ({
  __esModule: true,
  get default() {
    return mockImport();
  },
}));

let audio: HTMLAudioElement;
const update = jest.fn();
beforeAll(() => {
  // The Expo jsdom environment needs the standard URL parser for isHlsSource.
  Object.defineProperty(globalThis, 'URL', { configurable: true, writable: true, value: NodeURL });
});

beforeEach(() => {
  jest.clearAllMocks();
  audio = document.createElement('audio');
  jest.spyOn(window, 'Audio').mockImplementation(() => audio);
  jest.spyOn(audio, 'canPlayType').mockReturnValue('');
  jest.spyOn(audio, 'play').mockResolvedValue(undefined);
  jest.spyOn(audio, 'pause').mockImplementation(() => {});
  jest.spyOn(audio, 'load').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
});

function released() {
  expect(audio.pause).toHaveBeenCalledTimes(1);
  expect(audio.hasAttribute('src')).toBe(false);
  expect(audio.load).toHaveBeenCalledTimes(1);
}

it('keeps plain streams on the URL player without loading a playlist decoder', () => {
  const stop = startRadioStream(stream, update);
  expect(mockCreate).toHaveBeenCalledWith(stream);
  expect(player.play).toHaveBeenCalledTimes(1);
  expect(window.Audio).not.toHaveBeenCalled();
  expect(mockImport).not.toHaveBeenCalled();
  expect(Hls.isSupported).not.toHaveBeenCalled();
  stop();
  expect(player.remove).toHaveBeenCalledTimes(1);
});

it('uses native HLS through the tooling entry and forwards buffering, playback and completion', () => {
  const fallback = jest.requireActual<typeof import('../radioStream')>('../radioStream.ts');
  jest.mocked(audio.canPlayType).mockReturnValue('maybe');
  const stop = fallback.startRadioStream(playlist, update);
  expect(audio.canPlayType).toHaveBeenCalledWith('application/vnd.apple.mpegurl');
  expect(audio.preload).toBe('none');
  expect(audio.src).toBe(playlist);
  expect(audio.play).toHaveBeenCalledTimes(1);
  expect(mockImport).not.toHaveBeenCalled();
  expect(Hls.isSupported).not.toHaveBeenCalled();
  for (const event of ['waiting', 'playing', 'ended']) audio.dispatchEvent(new Event(event));
  expect(update.mock.calls).toEqual([['loading'], ['playing'], ['ended']]);
  stop();
  released();
});

it('reports browser playback rejection and media errors even when the element gives no details', async () => {
  jest.mocked(audio.canPlayType).mockReturnValue('probably');
  const blocked = new Error('play blocked');
  jest.mocked(audio.play).mockRejectedValueOnce(blocked);
  const stop = startRadioStream(playlist, update);
  await setImmediate();
  expect(update).toHaveBeenCalledWith({ error: blocked });
  audio.dispatchEvent(new Event('error'));
  expect(update).toHaveBeenLastCalledWith({ error: new Error('audio error') });
  const failure = { code: 3, message: 'decode failed' };
  Object.defineProperty(audio, 'error', { value: failure });
  audio.dispatchEvent(new Event('error'));
  expect(update).toHaveBeenLastCalledWith({ error: failure });
  stop();
  released();
});

it('attaches one HLS decoder to the audio element, forwarding only fatal errors', async () => {
  const stop = startRadioStream(playlist, update);
  await setImmediate();
  expect(Hls).toHaveBeenCalledTimes(1);
  expect(decoder.loadSource).toHaveBeenCalledWith(playlist);
  expect(decoder.attachMedia).toHaveBeenCalledWith(audio);
  expect(audio.play).toHaveBeenCalledTimes(1);
  expect(decoder.on).toHaveBeenCalledWith(Hls.Events.ERROR, expect.any(Function));
  const report = decoder.on.mock.calls[0][1];
  report('error', { fatal: false, details: 'retrying' });
  expect(update).not.toHaveBeenCalled();
  const failure = new Error('station unavailable');
  report('error', { fatal: true, error: failure });
  expect(update).toHaveBeenLastCalledWith({ error: failure });
  report('error', { fatal: true, details: 'invalid playlist' });
  expect(update).toHaveBeenLastCalledWith({ error: new Error('invalid playlist') });
  stop();
  expect(decoder.destroy).toHaveBeenCalledTimes(1);
  released();
});

it('never constructs or starts a decoder after the listener cancels pending playback', async () => {
  const stop = startRadioStream(playlist, update);
  stop();
  await setImmediate();
  expect(Hls).not.toHaveBeenCalled();
  expect(audio.play).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  released();
});

it('signals unsupported browsers without attempting playback', async () => {
  Hls.isSupported.mockReturnValueOnce(false);
  const stop = startRadioStream(playlist, update);
  await setImmediate();
  expect(update).toHaveBeenCalledWith({ error: new Error('HLS is not supported in this browser') });
  expect(Hls).not.toHaveBeenCalled();
  expect(audio.play).not.toHaveBeenCalled();
  stop();
  released();
});

it('reports a failed decoder download and allows a later attempt in the same tab', async () => {
  // Start with an empty module cache, independent of the other playlist tests.
  await jest.isolateModulesAsync(async () => {
    const web = jest.requireActual<typeof import('../radioStream.web')>('../radioStream.web');
    const offline = new Error('offline');
    mockImport.mockImplementationOnce(() => {
      throw offline;
    });
    const stop = web.startRadioStream(playlist, update);
    await setImmediate();
    expect(update).toHaveBeenCalledWith({ error: offline });
    expect(audio.play).not.toHaveBeenCalled();
    stop();
    const retry = web.startRadioStream(playlist, update);
    await setImmediate();
    expect(mockImport).toHaveBeenCalledTimes(2);
    expect(audio.play).toHaveBeenCalledTimes(1);
    retry();
    expect(decoder.destroy).toHaveBeenCalledTimes(1);
  });
});
