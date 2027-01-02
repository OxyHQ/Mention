import {
  MAX_STORY_OVERLAYS,
  MAX_STORY_POLL_OPTION_LENGTH,
  STORY_INTERACTIVE_KINDS,
  STORY_LAYER_MAX_SCALE,
  STORY_LAYER_MIN_SCALE,
  STORY_POLL_MAX_OPTIONS,
  STORY_POLL_MIN_OPTIONS,
  type CreateStoryLayer,
  type StoryLayer,
  type StoryLayerKind,
} from '@mention/shared-types/story';
import type { LocalCapture } from '@/components/Camera/useCaptureUpload';

/** The editor shares the viewer's representation. Local captures, thumbnails,
 * temporary ids, playback addresses and reader state never go into a request. */
export type DraftLayer = StoryLayer & { capture?: LocalCapture };
export type NewLayer = Omit<DraftLayer, 'x' | 'y' | 'id' | 'rotation'> & { rotation?: number };
export type Placement = Required<Pick<StoryLayer, 'x' | 'y' | 'scale' | 'rotation'>>;

export function canAddLayer(layers: readonly DraftLayer[], kind: StoryLayerKind) {
  return (
    layers.length < MAX_STORY_OVERLAYS &&
    (!(kind === 'drawing' || STORY_INTERACTIVE_KINDS.some((value) => kind === value)) ||
      !layers.some((layer) => layer.kind === kind))
  );
}

export function initialScale(kind: StoryLayerKind) {
  if (kind === 'photo' || kind === 'gif') return 0.8;
  return kind === 'sticker' || kind === 'emoji' || kind === 'avatar' ? 1.2 : 1;
}

export function addLayer(layers: DraftLayer[], entry: NewLayer) {
  if (!canAddLayer(layers, entry.kind)) return layers;
  let index = layers.length;
  while (layers.some(({ id }) => id === `${entry.kind}-${index}`)) index++;
  return [
    ...layers,
    {
      id: `${entry.kind}-${index}`,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      scale: initialScale(entry.kind),
      ...entry,
    },
  ];
}

export function moveLayer(layers: DraftLayer[], id: string, placement?: Placement) {
  const layer = layers.find((entry) => entry.id === id);
  if (!layer) return layers;
  const others = layers.filter((entry) => entry !== layer);
  if (!placement) return others;
  const { x, y, scale, rotation } = placement;
  if (![x, y, scale, rotation].every(Number.isFinite)) return layers;
  return [
    ...others,
    {
      ...layer,
      x: Math.min(1, Math.max(0, x)),
      y: Math.min(1, Math.max(0, y)),
      scale: Math.min(STORY_LAYER_MAX_SCALE, Math.max(STORY_LAYER_MIN_SCALE, scale)),
      rotation: ((rotation % 360) + 360) % 360,
    },
  ];
}

export function storyTag(text: string) {
  return Array.from(text.replace(/[^\p{L}\p{N}_]/gu, ''))
    .slice(0, 50)
    .join('');
}

/** Upgrade a bare host or an explicit http address, never a foreign scheme. */
export function storyAddress(input: string) {
  const written = input.trim();
  if (!written || /[\s\\]/.test(written) || /^(?!https?:\/\/)[a-z][\w+.-]*:/i.test(written)) return;
  try {
    const destination = new URL(`https://${written.replace(/^https?:\/\//i, '')}`);
    if (
      !destination.hostname.includes('.') ||
      destination.username ||
      destination.password ||
      destination.href.length > 2048
    )
      return;
    return destination;
  } catch {
    return;
  }
}

export function pollOptions(rows: string[]) {
  const options = rows.map((value) => value.trim()).filter(Boolean);
  if (
    options.length < STORY_POLL_MIN_OPTIONS ||
    options.length > STORY_POLL_MAX_OPTIONS ||
    options.some((value) => value.length > MAX_STORY_POLL_OPTION_LENGTH)
  )
    return;
  return options;
}

/** Use local wall time, including daylight-saving transitions on the chosen day. */
export function countdownEnd(day: Date | null, time: string | null, now: number) {
  if (!day || !time || !/^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(time)) return;
  const [hours, minutes] = time.split(':').map(Number);
  const date = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes);
  const delta = date.getTime() - now;
  if (date.getHours() !== hours || delta <= 60_000 || delta > 366 * 86_400_000) return;
  return date.toISOString();
}

export function isFileId(id?: string): id is string {
  return !!id && id.trim() === id && !/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(id);
}

export function storyOverlays(layers: DraftLayer[], uploads?: ReadonlyMap<string, string>) {
  const out: CreateStoryLayer[] = [];
  const unique = new Set<StoryLayerKind>();
  if (layers.length > MAX_STORY_OVERLAYS) return;
  for (const layer of layers) {
    const { kind, x, y, rotation, scale, text, url, image, music } = layer;
    if (kind === 'drawing' || STORY_INTERACTIVE_KINDS.some((value) => value === kind)) {
      if (unique.has(kind)) return;
      unique.add(kind);
    }
    const entry: CreateStoryLayer = { kind, x, y };
    if (scale !== undefined) entry.scale = scale;
    if (rotation) entry.rotation = rotation;
    if (text?.trim() && kind !== 'music' && kind !== 'location') entry.text = text.trim();
    switch (kind) {
      case 'text':
        if (layer.style) entry.style = layer.style;
        break;
      case 'mention':
        if (!layer.mentionedUserId?.trim()) return;
        entry.mentionedUserId = layer.mentionedUserId;
        break;
      case 'link':
        if (!url || !storyAddress(url)) return;
        entry.url = url;
        break;
      case 'avatar':
      case 'sticker':
        if (!image?.startsWith('https://')) return;
        entry.image = image;
        if (kind === 'sticker' && url?.startsWith('https://')) entry.url = url;
        break;
      case 'photo':
      case 'gif': {
        const mediaId = uploads?.get(layer.id) ?? layer.mediaId;
        if (!isFileId(mediaId)) return;
        entry.mediaId = mediaId;
        if (kind === 'photo') entry.photo = layer.photo;
        break;
      }
      case 'location':
        entry.location = layer.location;
        break;
      case 'poll':
        entry.poll = layer.poll;
        break;
      case 'question':
        if (layer.question?.answer) entry.question = { answer: layer.question.answer };
        break;
      case 'slider':
        entry.slider = layer.slider;
        break;
      case 'countdown':
        if (!layer.countdown || !(Date.parse(layer.countdown.endsAt) > Date.now())) return;
        entry.countdown = layer.countdown;
        break;
      case 'add_yours':
      case 'music':
        if (kind === 'add_yours') entry.addYours = layer.addYours;
        if (music && (kind === 'music' || layer.addYours?.variant === 'music')) {
          const { trackId, title, artist, startSec, coverUrl } = music;
          entry.music = { trackId, title, artist, startSec };
          if (coverUrl?.startsWith('https://')) entry.music.coverUrl = coverUrl;
        }
        break;
      case 'drawing':
        entry.drawing = layer.drawing;
        break;
      case 'reply':
        entry.subtitle = layer.subtitle;
        if (image?.startsWith('https://')) entry.image = image;
        break;
    }
    out.push(entry);
  }
  return out;
}
