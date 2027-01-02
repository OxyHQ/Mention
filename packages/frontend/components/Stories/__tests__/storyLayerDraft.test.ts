import { MAX_STORY_OVERLAYS, STORY_INTERACTIVE_KINDS } from '@mention/shared-types/story';
import { backgrounds, storyPreview, storyRequest } from '../storyDraft';
import {
  addLayer,
  canAddLayer,
  countdownEnd,
  initialScale,
  moveLayer,
  pollOptions,
  storyAddress,
  storyOverlays,
  storyTag,
  type DraftLayer,
  type NewLayer,
} from '../storyLayerDraft';
import { chips, kindFor, stickerTitle } from '../storyStickerPages';

const base = { x: 0.5, y: 0.5, rotation: 0 };
const stickers = (entry: NewLayer) => ({ ...base, id: 'draft', ...entry });
const draft = { words: '', colors: backgrounds[0] };
const file = { kind: 'photo', mediaId: 'file' } as const;

it('keeps the original order of all 18 chips and routes related forms through the same limits', () => {
  expect(chips).toEqual([
    'location',
    'mention',
    'music',
    'photo',
    'gif',
    'addYours',
    'frames',
    'reveal',
    'addYoursMusic',
    'question',
    'avatar',
    'addYoursTemplate',
    'emoji',
    'poll',
    'link',
    'slider',
    'hashtag',
    'countdown',
  ]);
  expect(kindFor('frames')).toBe('photo');
  for (const form of ['addYours', 'addYoursMusic', 'addYoursTemplate'] as const)
    expect(kindFor(form)).toBe('add_yours');
  expect(stickerTitle('chips')).toBe('stories.create.stickers');
  expect(stickerTitle('addYoursTemplate')).toBe('stories.create.sticker.addYoursTemplates');
  expect(stickerTitle('question')).toBe('stories.create.sticker.questions');
  expect(stickerTitle('slider')).toBe('stories.create.sticker.slider');
});

it('allows multiple destinations but only one of each interactive type, including a shared answer', () => {
  for (const kind of [...STORY_INTERACTIVE_KINDS, 'drawing'] as const) {
    const layers = addLayer([], { kind });
    expect(addLayer(layers, { kind })).toBe(layers);
    expect(storyOverlays([...layers, ...layers])).toBeUndefined();
  }
  const full = Array.from({ length: MAX_STORY_OVERLAYS }, () =>
    stickers({ kind: 'hashtag', text: 'ok' }),
  );
  expect(canAddLayer(full.slice(1), 'hashtag')).toBe(true);
  expect(canAddLayer(full, 'mention')).toBe(false);
  expect(storyRequest({ ...draft, layers: [...full, full[0]] }, 'everyone')).toBeUndefined();
});

it('scales, turns, brings forward and removes a layer without mutating an earlier placement', () => {
  let layers: DraftLayer[] = [];
  for (let i = 0; i < 3; i++) layers = addLayer(layers, file);
  const first = layers[0];
  expect(first).toMatchObject({ ...base, scale: 0.8 });
  expect(initialScale('avatar')).toBe(1.2);
  expect(initialScale('gif')).toBe(0.8);
  const moved = moveLayer(layers, first.id, { x: -1, y: 2, scale: 9, rotation: -25 });
  expect(moved.at(-1)).toMatchObject({ x: 0, y: 1, scale: 5, rotation: 335 });
  expect(first).toMatchObject(base);
  expect(moveLayer(moved, 'absent')).toBe(moved);
  expect(moveLayer(moved, first.id, { ...base, scale: NaN })).toBe(moved);
  const next = addLayer(moveLayer(moved, first.id), file);
  expect(next.map(({ id }) => id)).toEqual(['photo-1', 'photo-2', 'photo-3']);
});

it('retains letters, numbers and underscores from any script in a single tag', () => {
  expect(storyTag(' #Gira- Sol _ 🎉 2027')).toBe('GiraSol_2027');
  expect(storyTag('#東京22')).toBe('東京22');
  expect(storyTag('!!')).toBe('');
  expect(storyTag('f'.repeat(64))).toHaveLength(50);
});

it('offers only valid links with no credentials and explicit HTTPS', () => {
  expect(storyAddress(' news.example/test?q=story ')?.href).toBe(
    'https://news.example/test?q=story',
  );
  expect(storyAddress('http://other.example')?.protocol).toBe('https:');
  for (const value of [
    '',
    'no host',
    'localhost',
    'http://%',
    'data:host.test',
    'https://user:pass@host.test/',
    'file:///local',
  ])
    expect(storyAddress(value)).toBeUndefined();
});

it('normalizes two to four nonempty poll choices', () => {
  expect(pollOptions(['  day ', '', 'night '])).toEqual(['day', 'night']);
  for (const values of [[''], ['only'], ['one', 'x'.repeat(41)], ['a', 'b', '3', '4', '5']])
    expect(pollOptions(values)).toBeUndefined();
});

it('combines the local day and time and rejects invalid, expired and distant countdowns', () => {
  const local = new Date(2028, 9, 16);
  const now = local.getTime();
  expect(countdownEnd(local, '10:05', now)).toBe(new Date(2028, 9, 16, 10, 5).toISOString());
  expect(countdownEnd(null, '00:00', now)).toBeUndefined();
  for (const time of [null, '', '24:00', '00:61', '00:01', '00:00'])
    expect(countdownEnd(local, time, now)).toBeUndefined();
  expect(countdownEnd(new Date(2030, 1, 1), '00:00', now)).toBeUndefined();
  expect(
    storyOverlays([stickers({ kind: 'countdown', countdown: { endsAt: '2020-01-01' } })]),
  ).toBeUndefined();
});

it('draws local assets but publishes only typed settings, uploaded ids and public addresses', () => {
  const music = {
    trackId: 'track',
    artist: 'Artist',
    title: 'Title',
    startSec: 15,
    coverUrl: 'https://media.example/pic',
    previewUrl: 'https://private.example/play',
  };
  const layers = [
    stickers({ kind: 'photo', image: 'file:///local', photo: { frame: 'none' } }),
    {
      ...stickers({ kind: 'gif', mediaId: 'gif-file', videoUrl: 'https://private.example/video' }),
      id: 'gif',
    },
    stickers({
      kind: 'sticker',
      image: 'https://media.example/icon',
      url: 'https://media.example/animation',
    }),
    stickers({ kind: 'location', text: 'River', location: { name: 'River', lat: 0, lon: 2 } }),
    stickers({ kind: 'music', text: music.title, music }),
    stickers({ kind: 'add_yours', text: 'Your song', addYours: { variant: 'music' }, music }),
    stickers({ kind: 'poll', poll: { options: ['Tea', 'Coffee'] }, state: { voted: 1 } }),
    stickers({ kind: 'emoji', text: '😍' }),
    stickers({ kind: 'slider', slider: { emoji: '🌻' } }),
    stickers({ kind: 'link', url: 'https://host.test/' }),
    stickers({ kind: 'reveal', text: 'A clue' }),
  ];
  const editor = { ...draft, layers };
  expect(storyPreview(editor).overlays[0].image).toBe('file:///local');
  expect(storyRequest(editor, 'close_friends')).toBeUndefined();
  const payload = storyRequest(editor, 'everyone', undefined, new Map([['draft', 'photo-file']]));
  expect(payload?.overlays).toHaveLength(layers.length);
  expect(payload?.overlays?.[0]).toMatchObject({ mediaId: 'photo-file', photo: { frame: 'none' } });
  expect(payload?.overlays?.[1]).toMatchObject({ mediaId: 'gif-file' });
  expect(payload?.overlays?.[5]).toMatchObject({
    addYours: { variant: 'music' },
    music: { startSec: 15 },
  });
  expect(JSON.stringify(payload)).not.toMatch(
    /private\.example|file:\/|previewUrl|videoUrl|voted|draft/,
  );
});

it.each<NewLayer>([
  { kind: 'photo', mediaId: 'file:///temporary' },
  { kind: 'link', url: 'javascript:alert(1)' },
  { kind: 'sticker', image: 'file:///local' },
  { kind: 'avatar', image: 'http://test' },
  { kind: 'mention', text: '@display', mentionedUserId: '' },
])('rejects unresolved $kind layers before publication', (entry) => {
  expect(storyOverlays([stickers(entry)])).toBeUndefined();
});
