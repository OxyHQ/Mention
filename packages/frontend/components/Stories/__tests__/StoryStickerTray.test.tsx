import '@/test-support/nativeBloomMotion';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { useState } from 'react';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import { Button } from '@oxy.so/bloom/button';
import { StoryStickerChip, StoryStickerEditor } from '@oxy.so/bloom/chat-people';
import { TextFieldInput } from '@oxy.so/bloom/text-field';
import { Search } from '@oxy.so/bloom/search';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { toast } from '@oxy.so/bloom/toast';
import { launchCameraAsync, launchImageLibraryAsync } from 'expo-image-picker';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { authenticatedClient } from '@/utils/api';
import type { StoryLayer } from '@mention/shared-types/story';
import { StoryStickerCanvas } from '../StoryStickerCanvas';
import StoryStickerTray from '../StoryStickerTray';
import type { StickerPage } from '../storyStickerPages';

const mockServices = {
  users: { search: jest.fn() },
  http: { get: jest.fn(), getSessionEpoch: () => 1 },
  assets: { renderUrl: jest.fn(() => 'https://example.test/author') },
};
const mockStickers = { listPacks: jest.fn(), getPack: jest.fn(), search: jest.fn() };
const mockToggle = jest.fn();
const mockSearch = jest.fn();
jest.mock('@/lib/oxyServices', () => ({
  get oxyServices() {
    return mockServices;
  },
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: { id: 'creator', avatar: 'avatar-file' },
    canUsePrivateApi: true,
    oxyServices: mockServices,
  }),
}));
jest.mock('@oxy.so/stickers/react', () => ({ useStickersClient: () => mockStickers }));
jest.mock('@/components/common/VideoPlayer', () => () => null);
jest.mock('@/components/loading/ContentSkeleton', () => ({ MediaGridSkeleton: () => null }));
jest.mock('@/hooks/useInfiniteCatalogSearch', () => ({
  useInfiniteCatalogSearch: (...args: unknown[]) => mockSearch(...args),
}));
jest.mock('@/hooks/useProfileSongPreview', () => ({
  useProfileSongPreview: () => ({ toggle: mockToggle }),
}));
jest.mock('@/utils/api', () => ({ authenticatedClient: { get: jest.fn(), post: jest.fn() } }));
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('expo-font', () => ({ useFonts: () => [true, null], isLoaded: () => true }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const api = jest.mocked(authenticatedClient);
const onAdd = jest.fn();
const onSelect = jest.fn();
const onPlace = jest.fn();
let controller: AbortController;
let tree: ReactTestRenderer;
const add = (row: unknown) => onAdd(row);

function Tray({ first, layers }: { first: StickerPage; layers: StoryLayer[] }) {
  const [page, setPage] = useState(first);
  return (
    <StoryStickerTray
      key={page}
      page={page}
      onPage={setPage}
      layers={layers}
      busy={false}
      signal={controller.signal}
      onAdd={add}
      choose={async (action) => {
        const result = await action();
        if (result) add(result);
      }}
    />
  );
}

function mount(first: StickerPage, layers: StoryLayer[] = [], canvas = false) {
  act(() => {
    tree = create(
      <GestureHandlerRootView>
        <SafeAreaInsetsContext.Provider value={{ top: 0, bottom: 0, left: 0, right: 0 }}>
          <BloomThemeProvider fonts={false}>
            {canvas ? (
              <StoryStickerCanvas
                width={270}
                layers={layers}
                disabled={false}
                onSelect={onSelect}
                onPlace={onPlace}
              />
            ) : (
              <Tray {...{ first, layers }} />
            )}
          </BloomThemeProvider>
        </SafeAreaInsetsContext.Provider>
      </GestureHandlerRootView>,
    );
  });
}

const byId = (testID: string) => tree.root.findByProps({ testID }).props;
function button(label: string) {
  const instance = tree.root
    .findAllByType(Button)
    .find(({ props }) => props.children === label || props.accessibilityLabel === label);
  if (!instance) throw new Error(`No button titled ${label}`);
  return instance.props;
}
function field(value: string, index = 0) {
  act(() => tree.root.findAllByType(TextFieldInput)[index].props.onChangeText?.(value));
}
function query(value: string) {
  act(() => tree.root.findByType(Search).props.onChangeText?.(value));
}
async function flush(ms = 500) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}
const complete = () => act(() => byId('story-sticker-done').onPress());

beforeEach(() => {
  jest.clearAllMocks();
  mockServices.http.get.mockReset();
  jest.useFakeTimers();
  signInAs('creator');
  controller = new AbortController();
  api.get.mockResolvedValue({ data: { gifs: [] } } as never);
  mockStickers.listPacks.mockResolvedValue({ items: [] });
  mockStickers.search.mockResolvedValue([]);
  mockSearch.mockReturnValue({ results: [] });
});
afterEach(() => {
  act(() => tree?.unmount());
  controller.abort();
  signOutForTests();
  jest.useRealTimers();
});

it('filters the full original chip tray, keeps a prior question unique and creates a clean tag', async () => {
  mount('chips', [{ id: 'one', x: 0.4, y: 0.3, rotation: 0, kind: 'question', text: 'Question' }]);
  expect(tree.root.findAllByType(StoryStickerChip)).toHaveLength(18);
  expect(byId('story-chip-question').disabled).toBe(true);
  query('#Hash');
  expect(tree.root.findAllByType(StoryStickerChip)).toHaveLength(1);
  act(() => byId('story-chip-hashtag').onPress());
  field('#Déjà vu');
  complete();
  expect(onAdd).toHaveBeenCalledWith({ kind: 'hashtag', text: 'Déjàvu' });
  await flush();
  expect(api.get).not.toHaveBeenCalled();
});

it('only reports empty searches when there are no matching tools or artworks', async () => {
  mount('chips');
  await flush();
  expect(JSON.stringify(tree.toJSON())).not.toContain('search.noResults');
  query('hashtag');
  await flush();
  expect(JSON.stringify(tree.toJSON())).not.toContain('search.noResults');
  query('nonexistent');
  await flush();
  expect(JSON.stringify(tree.toJSON())).toContain('search.noResults');
  expect(JSON.stringify(tree.toJSON())).not.toContain('stories.sticker.empty');
});

it('turns a resolved profile into a mention and drops slow searches when typing', async () => {
  let finish!: () => void;
  mockServices.users.search
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ data: [{ id: 'one', username: 'seabird' }] });
        }),
    )
    .mockResolvedValueOnce({
      data: [{ id: 'two', username: 'ocean', name: { displayName: 'Ocean' } }],
    });
  mount('mention');
  query('@sea');
  await flush(250);
  query('ocean');
  expect(mockServices.users.search.mock.calls[0][2].signal.aborted).toBe(true);
  await flush(250);
  await act(async () => finish());
  expect(JSON.stringify(tree.toJSON())).not.toContain('seabird');
  act(() => byId('story-mention-two').onPress());
  expect(onAdd).toHaveBeenCalledWith({ kind: 'mention', mentionedUserId: 'two', text: '@ocean' });
});

it('requires 3 letters for a place, handles failure, and cancels a retry on sheet retirement', async () => {
  mockServices.http.get
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ results: [] });
  mount('location');
  query('ne');
  await flush();
  expect(mockServices.http.get).not.toHaveBeenCalled();
  query('near');
  await flush();
  act(() => button('common.retry').onPress());
  controller.abort();
  await flush();
  expect(mockServices.http.get).toHaveBeenCalledTimes(1);
});

it('keeps options editable, requires two and sends a poll without empty rows', () => {
  mount('poll');
  field('Day?');
  field('Sun', 1);
  expect(byId('story-sticker-done').disabled).toBe(true);
  act(() => button('stories.create.pollAdd').onPress());
  field('Moon', 3);
  complete();
  expect(onAdd).toHaveBeenCalledWith({
    kind: 'poll',
    text: 'Day?',
    poll: { options: ['Sun', 'Moon'] },
  });
});

it.each([
  ['question', '   Hello?   ', { kind: 'question', text: 'Hello?' }],
  [
    'addYours',
    'Your lunch',
    { kind: 'add_yours', text: 'Your lunch', addYours: { variant: 'prompt' } },
  ],
  [
    'addYoursTemplate',
    'Copy me',
    { kind: 'add_yours', text: 'Copy me', addYours: { variant: 'template' } },
  ],
  ['reveal', 'My secret', { kind: 'reveal', text: 'My secret' }],
  ['link', 'site.test/hi', { kind: 'link', text: 'site.test', url: 'https://site.test/hi' }],
] as const)('creates a %s layer', (page, words, expected) => {
  mount(page);
  field(words);
  complete();
  expect(onAdd).toHaveBeenCalledWith(expected);
});

it('rejects unsafe destinations even if the input is populated', () => {
  mount('link');
  field('javascript:bad.example');
  complete();
  expect(toast).toHaveBeenCalledWith('stories.create.badLink', { type: 'error' });
  expect(onAdd).not.toHaveBeenCalled();
});

it('distinguishes a single-tap reaction from a slider with a chosen thumb', () => {
  mount('chips');
  act(() => byId('story-chip-slider').onPress());
  act(() => button('❤️').onPress());
  field('How much?');
  complete();
  expect(onAdd).toHaveBeenCalledWith({ kind: 'slider', text: 'How much?', slider: { emoji: '❤️' } });
  expect(api.post).not.toHaveBeenCalled();
});

it('adds a reaction immediately and places a real avatar on request', () => {
  mount('chips');
  act(() => byId('story-chip-avatar').onPress());
  expect(onAdd).toHaveBeenCalledWith({ kind: 'avatar', image: 'https://example.test/author' });
  act(() => byId('story-chip-emoji').onPress());
  act(() => button('🔥').onPress());
  expect(onAdd).toHaveBeenCalledWith({ kind: 'emoji', text: '🔥' });
});

it('translates the selected local time into an ISO countdown', () => {
  mount('countdown');
  field('Opening');
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  act(() => byId('story-countdown-date').onChange(tomorrow));
  act(() => byId('story-countdown-time').onChange('12:30'));
  complete();
  tomorrow.setHours(12, 30, 0, 0);
  expect(onAdd).toHaveBeenCalledWith({
    kind: 'countdown',
    text: 'Opening',
    countdown: { endsAt: tomorrow.toISOString() },
  });
});

it('keeps the frame local, uses the chosen camera picture and allows a caption', async () => {
  jest.mocked(launchCameraAsync).mockResolvedValueOnce({
    canceled: false,
    assets: [
      {
        width: 500,
        height: 500,
        type: 'image',
        uri: 'file:///camera.png',
        mimeType: 'image/png',
      },
    ],
  });
  mount('frames');
  expect(byId('story-sticker-done').disabled).toBe(true);
  await act(async () => button('stories.create.camera').onPress());
  field('Sunrise');
  complete();
  expect(onAdd).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: 'photo',
      image: 'file:///camera.png',
      rotation: 356,
      photo: { frame: 'polaroid', caption: 'Sunrise', takenAt: expect.any(String) },
    }),
  );
  expect(launchImageLibraryAsync).not.toHaveBeenCalled();
  expect(api.post).not.toHaveBeenCalled();
});

it('binds placement, pressing and removal to the corresponding editor layer', () => {
  const layer = {
    kind: 'hashtag' as const,
    id: 'blue',
    x: 0.2,
    y: 0.6,
    rotation: 12,
    text: 'blue',
  };
  mount('chips', [layer], true);
  const editor = tree.root.findByType(StoryStickerEditor).props;
  expect(editor.frame).toEqual({ width: 270, height: 480 });
  act(() => editor.onPress());
  expect(onSelect).toHaveBeenCalledWith(layer);
  const moved = { x: 0.7, y: 0.4, rotation: 27, scale: 1.5 };
  act(() => editor.onChange(moved));
  expect(onPlace).toHaveBeenCalledWith('blue', moved);
  act(() => editor.onRemove?.());
  expect(onPlace).toHaveBeenLastCalledWith('blue');
});

it('looks up a place through Oxy and submits its coordinates, never its local search query', async () => {
  mockServices.http.get.mockResolvedValueOnce({
    results: [
      {
        name: 'Bay',
        displayName: 'Bay, Town',
        metadata: { placeId: 8 },
        coordinates: { lat: 0, lon: 1 },
      },
    ],
  });
  mount('location');
  query('shore');
  await flush();
  act(() => byId('story-place-0').onPress());
  expect(onAdd).toHaveBeenCalledWith({
    kind: 'location',
    text: 'Bay',
    location: { name: 'Bay', placeId: '8', lat: 0, lon: 1 },
  });
});

it.each(['music', 'addYoursMusic'] as const)(
  'previews and trims the selected %s song without accepting unavailable results',
  (page) => {
    const song = {
      syraTrackId: 'track',
      previewAvailable: true,
      title: 'Light',
      artist: 'Test',
      durationSec: 42,
      previewUrl: 'https://sample.test/output',
    };
    mockSearch.mockReturnValue({
      results: [{ ...song, syraTrackId: 'silent', previewAvailable: false }, song],
    });
    mount(page);
    expect(tree.root.findAllByProps({ testID: 'story-song-silent' })).toHaveLength(0);
    act(() => button('stories.create.playSnippet').onPress());
    expect(mockToggle).toHaveBeenCalledTimes(1);
    act(() => byId('story-song-track').onPress());
    const slider = byId('story-song-start');
    expect(slider.max).toBe(27);
    act(() => slider.onValueChange?.(12));
    if (page === 'addYoursMusic') {
      expect(byId('story-sticker-done').disabled).toBe(true);
      field('Your song');
    }
    complete();
    expect(onAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: page === 'music' ? 'music' : 'add_yours',
        music: expect.objectContaining({
          trackId: 'track',
          title: 'Light',
          artist: 'Test',
          startSec: 12,
        }),
        ...(page === 'addYoursMusic' ? { text: 'Your song', addYours: { variant: 'music' } } : {}),
      }),
    );
  },
);

it('shows a preview of the catalogue then selects only trusted stills, keeping third-party animations out', async () => {
  const asset = {
    id: 'one',
    fallback: { url: 'https://catalogue.test/still' },
    animation: { url: 'https://untrusted.test/json' },
    emoji: ['🎈'],
    keywords: [],
  };
  mockStickers.listPacks.mockResolvedValue({ items: [{ slug: 'pack' }] });
  mockStickers.getPack.mockResolvedValue({ stickers: [asset] });
  mount('chips');
  await flush(1);
  act(() => byId('story-open-stickers').onPress());
  await flush(1);
  act(() => byId('story-stickers-one').onPress());
  expect(onAdd).toHaveBeenCalledWith({ kind: 'sticker', image: asset.fallback.url, text: '🎈' });
  expect(api.post).not.toHaveBeenCalled();
});

it('imports a chosen GIF only on explicit press and retains its file id', async () => {
  const gif = {
    id: 'gif',
    title: 'Wave',
    previewUrl: 'https://gif.test/movie',
    mp4Url: 'https://gif.test/full',
  };
  api.get.mockResolvedValue({ data: { gifs: [gif] } } as never);
  api.post.mockResolvedValueOnce({
    data: { fileId: 'file', mp4Url: 'https://media.test/full' },
  } as never);
  mount('gif');
  await flush(1);
  expect(api.post).not.toHaveBeenCalled();
  await act(async () => byId('story-gif-gif').onPress());
  expect(api.post).toHaveBeenCalledWith('/gifs/use', expect.objectContaining({ title: 'Wave' }), {
    signal: controller.signal,
  });
  expect(onAdd).toHaveBeenCalledWith({
    kind: 'gif',
    mediaId: 'file',
    videoUrl: 'https://media.test/full',
    text: 'Wave',
  });
});

it('ignores a cancelled photo selection and preserves the local image on a successful retry', async () => {
  const photo = {
    width: 30,
    height: 60,
    type: 'image' as const,
    uri: 'file:///pic.png',
    mimeType: 'image/png',
  };
  jest
    .mocked(launchImageLibraryAsync)
    .mockResolvedValueOnce({ canceled: true, assets: null })
    .mockResolvedValueOnce({ canceled: false, assets: [photo] });
  mount('chips');
  await act(async () => byId('story-chip-photo').onPress());
  expect(onAdd).not.toHaveBeenCalled();
  await act(async () => byId('story-chip-photo').onPress());
  expect(onAdd).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: 'photo',
      image: photo.uri,
      photo: { frame: 'none' },
      capture: expect.objectContaining({ kind: 'image', uri: photo.uri }),
    }),
  );
});
