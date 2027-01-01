import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Text } from 'react-native';
import { Button } from '@oxy.so/bloom/button';
import { WatchCaptions } from '../WatchCaptions';

jest.mock('@/config', () => ({ API_URL: 'https://api.mention.test' }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const path = '/watch/film/subtitles/en.vtt';
const subtitle = 'WEBVTT\n\n00:00.250 --> 00:02.000\n<b>Example</b> cue';
let renderer: ReactTestRenderer;
async function mount(url = path) {
  await act(async () => {
    renderer = create(<WatchCaptions time={1} url={url} />);
  });
}
afterEach(() => {
  act(() => renderer.unmount());
  jest.restoreAllMocks();
});

it('loads a sidecar once without account credentials, exposes cue text politely and clears it at the boundary', async () => {
  const request = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(subtitle));
  await mount();
  expect(request).toHaveBeenCalledWith(
    `https://api.mention.test${path}`,
    expect.objectContaining({ credentials: 'omit' }),
  );
  const signal = request.mock.calls[0][1]?.signal;
  expect(signal?.aborted).toBe(false);
  const cue = renderer.root.findByType(Text);
  expect(cue.props.accessibilityLiveRegion).toBe('polite');
  expect(cue.props.accessibilityLabel).toBe('Example cue');
  act(() => renderer.update(<WatchCaptions time={2} url={path} />));
  expect(renderer.root.findAllByType(Text)).toHaveLength(0);
  expect(request).toHaveBeenCalledTimes(1);
  act(() => renderer.update(<Text />));
  expect(signal?.aborted).toBe(true);
});

it('retries only the selected file after a server failure', async () => {
  const request = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(subtitle));
  await mount();
  const retry = renderer.root.findByType(Button);
  expect(retry.props.accessibilityLabel).toContain('common.retry');
  await act(async () => retry.props.onPress());
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][1]?.cache).toBe('reload');
  expect(renderer.root.findByType(Text).props.children).toBe('Example cue');
});

it.each([
  'http://media.example/cc.vtt',
  'https://user:secret@media.example/cc.vtt',
  'data:text/plain,hello',
])('does not request an unsafe sidecar URL %s', async (url) => {
  const request = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected'));
  await mount(url);
  expect(request).not.toHaveBeenCalled();
  expect(renderer.root.findByType(Button)).toBeTruthy();
});
