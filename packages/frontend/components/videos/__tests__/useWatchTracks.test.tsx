import { useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { PlaybackControls } from '@/components/common/VideoPlayer';
import { useWatchTracks } from '../useWatchTracks';

const mockRead = jest.fn();
const mockSave = jest.fn();
const mockEvents = new Map<string, () => void>();
jest.mock('@/utils/storage', () => ({
  Storage: {
    get: (key: string) => mockRead(key),
    set: (...args: unknown[]) => mockSave(...args),
  },
}));
jest.mock('expo', () => ({
  useEventListener: (_player: unknown, event: string, listen: () => void) =>
    mockEvents.set(event, listen),
}));

function track(id: string, language: string) {
  return { id, language, label: id };
}
const english = track('english', 'en');
const spanish = track('spanish', 'es');
const player = () => ({ availableAudioTracks: [english, spanish], audioTrack: english });
let current!: ReturnType<typeof useWatchTracks>;
let tree: ReactTestRenderer | undefined;
type AudioPreference = Parameters<typeof useWatchTracks>[1];
function Player({ decoder, film }: { decoder: ReturnType<typeof player>; film?: AudioPreference }) {
  const value = useWatchTracks({ player: decoder } as unknown as PlaybackControls, film);
  useEffect(() => {
    current = value;
  }, [value]);
  return null;
}
async function mount(decoder: ReturnType<typeof player>, film?: AudioPreference) {
  await act(async () => {
    tree = create(<Player decoder={decoder} film={film} />);
  });
}
beforeEach(() => {
  mockEvents.clear();
  mockRead.mockReset().mockResolvedValue(null);
  mockSave.mockReset();
});
afterEach(() => {
  act(() => tree?.unmount());
  tree = undefined;
});

it('uses the actual native language across playlists, even when the track id and order change', async () => {
  const first = player();
  await mount(first);
  act(() => current.audio?.onChange('spanish'));
  expect(first.audioTrack).toEqual(spanish);
  expect(mockSave).toHaveBeenCalledWith('bloom.video.audio', { lang: 'es' });
  mockRead.mockResolvedValue(mockSave.mock.calls[0]?.[1]);
  act(() => tree?.unmount());
  const next = player();
  const translated = track('new-id', 'es-AR');
  next.availableAudioTracks = [translated, english];
  await mount(next);
  expect(next.audioTrack).toEqual(translated);
  expect(mockSave).toHaveBeenCalledTimes(1);
});

it('resolves the preferred language when native metadata arrives without overriding manual changes', async () => {
  mockRead.mockResolvedValue({ lang: 'es-MX' });
  const decoder = player();
  decoder.availableAudioTracks = [english];
  await mount(decoder);
  expect(current.audio).toBeUndefined();
  decoder.availableAudioTracks.push(track('argentina', 'es-AR'), spanish);
  await act(async () => mockEvents.get('availableAudioTracksChange')?.());
  expect(decoder.audioTrack).toEqual(spanish);
  act(() => current.audio?.onChange('english'));
  act(() => mockEvents.get('audioTrackChange')?.());
  expect(decoder.audioTrack).toEqual(english);
  expect(mockSave).toHaveBeenCalledTimes(1);
});

it('never overwrites a manual choice with a late preference read or saves a track id as a language', async () => {
  let finish!: (value: { lang: string }) => void;
  mockRead.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const decoder = player();
  const other = track('voice', 'und');
  decoder.availableAudioTracks.push(other);
  await mount(decoder);
  act(() => current.audio?.onChange('voice'));
  await act(async () => finish({ lang: 'es' }));
  expect(decoder.audioTrack).toEqual(other);
  expect(mockSave).not.toHaveBeenCalled();
});

it.each([{ lang: 'fr' }, { lang: 1 }, { lang: 'unavailable' }, null])(
  'leaves the decoder default alone when %p has no match',
  async (saved) => {
    mockRead.mockResolvedValue(saved);
    const decoder = player();
    await mount(decoder);
    act(() => current.audio?.onChange(null));
    act(() => current.audio?.onChange('missing'));
    expect(decoder.audioTrack).toEqual(english);
    expect(mockSave).not.toHaveBeenCalled();
  },
);

it('does not apply a late storage response after the decoder has gone', async () => {
  let finish!: (data: { lang: string }) => void;
  mockRead.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const decoder = player();
  await mount(decoder);
  act(() => tree?.unmount());
  await act(async () => finish({ lang: 'es' }));
  expect(decoder.audioTrack).toEqual(english);
});

const film = {
  languages: ['fr', 'es-ES'],
  tracks: [
    { label: 'English', language: 'en', kind: 'original' },
    { label: 'Español', language: 'es-419', kind: 'dub' },
    { label: 'Français AD', language: 'fr', kind: 'audio-description' },
  ],
} as const;

it.each([null, { lang: 'de' }, { lang: 'fr' }])(
  'tries a regional dub before the default when %p has no regular track',
  async (saved) => {
    mockRead.mockResolvedValue(saved);
    const dub = track('Español', 'es-419');
    const decoder = {
      availableAudioTracks: [english, track('Français AD', 'fr'), dub],
      audioTrack: english,
    };
    await mount(decoder, film);
    expect(decoder.audioTrack).toEqual(dub);
    expect(mockSave).not.toHaveBeenCalled();
  },
);

it('keeps a prior explicit preference above the film language order', async () => {
  mockRead.mockResolvedValue({ lang: 'en-US' });
  const decoder = player();
  await mount(decoder, film);
  expect(decoder.audioTrack).toEqual(english);
  expect(mockSave).not.toHaveBeenCalled();
});

it('never auto-selects an audio description with the same language as a dub', async () => {
  const decoder = player();
  decoder.availableAudioTracks.unshift(track('Español AD', 'es'));
  await mount(decoder, {
    languages: ['es'],
    tracks: [
      { label: 'English', language: 'en', kind: 'original' },
      { label: 'spanish', language: 'es', kind: 'dub' },
      { label: 'Español AD', language: 'es', kind: 'audio-description' },
    ],
  });
  expect(decoder.audioTrack).toEqual(spanish);
  expect(mockSave).not.toHaveBeenCalled();
});

it('does not start a description or change a single regular audio track', async () => {
  const decoder = {
    availableAudioTracks: [english, track('Français AD', 'fr')],
    audioTrack: english,
  };
  await mount(decoder, film);
  expect(decoder.audioTrack).toEqual(english);
  expect(mockSave).not.toHaveBeenCalled();
});
