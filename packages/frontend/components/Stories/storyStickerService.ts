import {
  MAX_STORY_ANSWER_LENGTH,
  type StoryStickerEvent,
  type HydratedStory,
  type StoryAddYoursResponse,
  type StoryLayer,
  type StoryLayerState,
  type StoryStickerResponsesResponse,
  type StoryStickerStateResponse,
} from '@mention/shared-types/story';
import { currentAccountId } from '@/lib/accountScope';
import { authenticatedClient } from '@/utils/api';
import { storySession } from './storySession';
import { storyContent } from './tray';

export type StickerAction =
  | { kind: 'poll'; option: number }
  | { kind: 'slider'; value: number }
  | { kind: 'question'; text: string }
  | { kind: 'countdown'; on: boolean };

export function acceptsStoryAnswer(text: string) {
  const trimmed = text.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_STORY_ANSWER_LENGTH;
}

export function canAnswerSticker(layer: StoryLayer, state: StoryLayerState | undefined) {
  switch (layer.kind) {
    case 'poll':
      return !!layer.poll && state?.voted === undefined;
    case 'slider':
      return !!layer.slider && state?.value === undefined;
    case 'question':
      return layer.question?.answer === undefined;
    case 'countdown':
      return Date.parse(layer.countdown?.endsAt ?? '') > Date.now();
    default:
      return false;
  }
}

/** Match only the server's aggregate fields. A response never contains private
 * text or another viewer's vote, even when the author is a reader elsewhere. */
export function authorUpdate(
  item: HydratedStory | undefined,
  event: unknown,
): StoryStickerEvent | undefined {
  if (!item || !event || typeof event !== 'object') return;
  const { storyId, overlayId, state } = event as Partial<StoryStickerEvent>;
  if (!overlayId || storyId !== item.id || !state || typeof state !== 'object') return;
  const layer = item.overlays.find((entry) => entry.id === overlayId);
  const { responders, counts, average } = state;
  if (responders === undefined || !Number.isSafeInteger(responders) || responders < 0) return;
  if (layer?.kind === 'poll' && layer.poll) {
    if (
      !Array.isArray(counts) ||
      counts.length > layer.poll.options.length ||
      !counts.every((n) => Number.isSafeInteger(n) && n >= 0) ||
      counts.reduce((sum, n) => sum + n, 0) !== responders
    )
      return;
    return { storyId, overlayId, state: { responders, counts } };
  }
  if (layer?.kind === 'slider') {
    if (!responders) return { storyId, overlayId, state: { responders } };
    if (typeof average !== 'number' || !Number.isFinite(average) || average < 0 || average > 1)
      return;
    return { storyId, overlayId, state: { responders, average } };
  }
  if (layer?.kind === 'question' || layer?.kind === 'countdown' || layer?.kind === 'add_yours') {
    return { storyId, overlayId, state: { responders } };
  }
}

function segment(id: string) {
  if (!id || id === '.' || id === '..') throw new Error('Invalid sticker address');
  return encodeURIComponent(id);
}

/** One visible story. The same reader id after switching away and back is a new session. */
export function storyStickerSession(
  viewer: string,
  owner: string,
  readItem: () => HydratedStory | undefined,
  canPost: boolean,
) {
  const item = readItem();
  if (!item) return null;
  const content = storyContent(item);
  if (!owner || !item.id || content.kind === 'hidden' || content.kind === 'unavailable')
    return null;
  const storyId = item.id;
  const session = storySession(viewer);
  if (!session) return null;
  const controller = new AbortController();
  const { signal } = controller;
  function close() {
    controller.abort();
    session?.onClosed();
  }
  session.signal.addEventListener('abort', close, { once: true });
  const active = () => {
    const latest = readItem();
    if (signal.aborted || currentAccountId() !== viewer || latest?.id !== storyId) return false;
    const { kind } = storyContent(latest);
    return kind !== 'hidden' && kind !== 'unavailable';
  };
  const own = viewer === owner;
  function check() {
    if (!active()) throw new Error('Story reader changed');
  }
  function find(id: string) {
    check();
    const layer = readItem()?.overlays.find((entry) => entry.id === id);
    if (!layer) throw new Error('Unknown story sticker');
    return layer;
  }
  const path = (id: string) => `/stories/${segment(storyId)}/stickers/${segment(id)}`;

  async function respond(id: string, action: StickerAction) {
    const layer = find(id);
    if (
      own ||
      !canPost ||
      !(Date.parse(readItem()?.expiresAt ?? '') > Date.now()) ||
      layer.kind !== action.kind ||
      !canAnswerSticker(layer, layer.state)
    ) {
      throw new Error('Story sticker is read-only');
    }
    const base = path(id);
    const send = async () => {
      switch (action.kind) {
        case 'poll': {
          const { option } = action;
          if (!Number.isInteger(option) || !layer.poll?.options[option])
            throw new Error('Invalid poll option');
          return authenticatedClient.post<StoryStickerStateResponse>(
            `${base}/vote`,
            { option },
            { signal },
          );
        }
        case 'slider': {
          const { value } = action;
          if (!Number.isFinite(value) || value < 0 || value > 1)
            throw new Error('Invalid slider value');
          return authenticatedClient.post<StoryStickerStateResponse>(
            `${base}/slide`,
            { value },
            { signal },
          );
        }
        case 'question': {
          if (!acceptsStoryAnswer(action.text)) throw new Error('Invalid answer');
          return authenticatedClient.post<StoryStickerStateResponse>(
            `${base}/answers`,
            { text: action.text.trim() },
            { signal },
          );
        }
        case 'countdown':
          return action.on
            ? authenticatedClient.put<StoryStickerStateResponse>(`${base}/reminder`, undefined, {
                signal,
              })
            : authenticatedClient.delete<StoryStickerStateResponse>(`${base}/reminder`, { signal });
      }
    };
    const { data } = await send();
    check();
    return data.state;
  }

  async function responses(id: string) {
    const layer = find(id);
    if (!own || !['poll', 'slider', 'question', 'countdown'].includes(layer.kind)) {
      throw new Error('Only the story author may read responses');
    }
    const { data } = await authenticatedClient.get<StoryStickerResponsesResponse>(
      `${path(id)}/responses`,
      { signal },
    );
    check();
    return data;
  }

  async function hide(id: string, response: string) {
    if (find(id).kind !== 'question' || !own || !canPost)
      throw new Error('Cannot hide this response');
    await authenticatedClient.delete(`${path(id)}/responses/${segment(response)}`, { signal });
    check();
  }

  async function chain(id: string) {
    if (find(id).kind !== 'add_yours') throw new Error('Unknown story prompt');
    const { data } = await authenticatedClient.get<StoryAddYoursResponse>(
      `/stories/stickers/${segment(id)}/add-yours`,
      { signal },
    );
    check();
    if (
      data.prompt.storyId !== storyId ||
      data.prompt.overlayId !== id ||
      data.prompt.user.id !== owner
    ) {
      throw new Error('Story prompt changed');
    }
    return data;
  }
  return { active, close, respond, responses, hide, chain };
}

export type StickerSession = NonNullable<ReturnType<typeof storyStickerSession>>;
