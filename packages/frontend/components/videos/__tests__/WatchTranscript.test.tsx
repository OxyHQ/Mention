import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { View } from 'react-native';
import { Button } from '@oxy.so/bloom/button';
import { Dialog } from '@oxy.so/bloom/dialog';
import { DropdownMenuRadioGroup } from '@oxy.so/bloom/dropdown-menu';
import { Item } from '@oxy.so/bloom/item';
import { Search } from '@oxy.so/bloom/search';
import { createWatchClock } from '../watchMedia';
import WatchTranscript from '../WatchTranscript';

let mockInline = true;
let mockLocale = 'es-ES';
jest.mock('@/config', () => ({ API_URL: 'https://api.mention.test' }));
jest.mock('@/hooks/useOptimizedMediaQuery', () => ({ useIsScreenNotMobile: () => mockInline }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/item', () => ({ Item: 'Item' }));
jest.mock('@oxy.so/bloom/dialog', () => ({ Dialog: 'Dialog' }));
jest.mock('@oxy.so/bloom/search', () => ({ Search: 'Search' }));
jest.mock('@oxy.so/bloom/dropdown-menu', () => ({
  DropdownMenu: 'DropdownMenu',
  DropdownMenuContent: 'DropdownMenuContent',
  DropdownMenuTrigger: 'DropdownMenuTrigger',
  DropdownMenuRadioGroup: 'DropdownMenuRadioGroup',
  DropdownMenuRadioItem: 'DropdownMenuRadioItem',
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { time: string }) =>
      values?.time ? `Play from ${values.time}` : key,
    i18n: { language: mockLocale, resolvedLanguage: mockLocale },
  }),
}));

const captions = [
  { language: 'en', label: 'English', url: '/en.vtt' },
  { language: 'es-419', label: 'Español latino', url: '/latino.vtt' },
  { language: 'es-ES', label: 'Español', url: '/es.vtt' },
];
const spanish = `WEBVTT

00:00.000 --> 00:01.100
¡Hola!

00:01.250 --> 00:02.000
<b>Viaje</b>
a Málaga

00:02.000 --> 00:03.000
Viaje a Málaga

00:04.000 --> 00:05.000
Final`;
const close = jest.fn();
let tree: ReactTestRenderer;
async function render(tracks = captions) {
  const clock = createWatchClock(1);
  await act(async () => {
    tree = create(<WatchTranscript clock={clock} captions={tracks} onClose={close} />);
  });
  return clock;
}
const rows = () => tree.root.findAllByType(Item).map((item) => item.props);
const text = () => JSON.stringify(tree.toJSON());
function search(value: string) {
  act(() => tree.root.findByType(Search).props.onChangeText(value));
}
beforeEach(() => {
  mockInline = true;
  mockLocale = 'es-ES';
  close.mockClear();
});
afterEach(() => {
  act(() => tree.unmount());
  jest.restoreAllMocks();
});

it('loads only the exact locale without credentials, joins scrolling cues and follows seek availability', async () => {
  const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(spanish));
  const clock = await render();
  expect(fetch).toHaveBeenCalledWith(
    'https://api.mention.test/es.vtt',
    expect.objectContaining({ credentials: 'omit', cache: 'default' }),
  );
  expect(tree.root.findAllByType(Dialog)).toHaveLength(0);
  expect(rows().map((row) => row.title)).toEqual(['¡Hola!', 'Viaje a Málaga', 'Final']);
  expect(rows()[1].onPress).toBeUndefined();
  const seek = jest.fn();
  let detach!: () => void;
  act(() => {
    detach = clock.bindSeek(4, seek);
  });
  expect(rows()[1].accessibilityLabel).toBe('Play from 0:01 · Viaje a Málaga');
  act(() => rows()[1].onPress());
  expect(seek).toHaveBeenLastCalledWith(1.25);
  expect(rows()[2].onPress).toBeUndefined();
  search('  MALAGA ');
  expect(rows().map((row) => row.title)).toEqual(['Viaje a Málaga']);
  search('ausente');
  expect(text()).toContain('watch.transcript.noMatches');
  act(() => tree.root.findByType(Search).props.onClearText());
  expect(rows()).toHaveLength(3);
  act(() => detach());
  expect(rows()[1].onPress).toBeUndefined();
  act(() => tree.root.findByProps({ accessibilityLabel: 'common.close' }).props.onPress());
  expect(close).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('opens a phone sheet, prefers a regional match and ignores a late previous track', async () => {
  mockLocale = 'es_MX';
  mockInline = false;
  let late!: (response: Response) => void;
  const fetch = jest
    .spyOn(globalThis, 'fetch')
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          late = resolve;
        }),
    )
    .mockResolvedValueOnce(new Response('WEBVTT\n\n00:00.000 --> 00:03.000\nHello'));
  await render();
  expect(tree.root.findByType(Dialog).props.placement).toBe('bottom');
  expect(fetch.mock.calls[0][0]).toBe('https://api.mention.test/latino.vtt');
  expect(text()).toContain('common.loading');
  search('hello');
  await act(async () => tree.root.findByType(DropdownMenuRadioGroup).props.onValueChange('0'));
  expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(fetch.mock.calls[1][0]).toBe('https://api.mention.test/en.vtt');
  await act(async () => late(new Response(spanish)));
  expect(rows().map((row) => row.title)).toEqual(['Hello']);
  expect(tree.root.findByType(Search).props.value).toBe('hello');
  act(() => tree.root.findByType(Dialog).props.onClose());
  expect(close).toHaveBeenCalledTimes(1);
});

it('falls back to the first track, offers retry on empty and failed files, and cancels on close', async () => {
  mockLocale = 'ca';
  const fetch = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response('WEBVTT'))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(spanish));
  await render([captions[0]]);
  expect(tree.root.findAllByType(DropdownMenuRadioGroup)).toHaveLength(0);
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(text()).toContain('watch.transcript.failed');
    const retry = tree.root
      .findAllByType(Button)
      .find((button) => button.props.children === 'common.retry');
    await act(async () => retry?.props.onPress());
  }
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(fetch.mock.calls[2][1]?.cache).toBe('reload');
  expect(rows()).toHaveLength(3);
  act(() => tree.update(<View />));
  expect(fetch.mock.calls[2][1]?.signal?.aborted).toBe(true);
});

it('bounds the inline list without hiding matches at the end of the transcript', async () => {
  const contents = Array.from({ length: 80 }, (_, n) => `00:00.000 --> 00:01.000\nLine ${n}`).join(
    '\n\n',
  );
  jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(contents));
  await render();
  expect(rows().length).toBeLessThan(80);
  search('line 79');
  expect(rows().map((row) => row.title)).toEqual(['Line 79']);
  search('');
  const more = tree.root
    .findAllByType(Button)
    .find((button) => button.props.children === 'common.loadMore');
  act(() => more?.props.onPress());
  expect(rows()).toHaveLength(80);
});
