import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  MAX_STORY_TEXT_LENGTH,
  type HydratedStory,
  type StoryHighlightResponse,
} from '@mention/shared-types/story';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from '@oxy.so/bloom/toast';
import type { Href } from '@/lib/navigation/router';
import { authenticatedClient } from '@/utils/api';
import { ownStoryActions } from './highlightActions';
import { storyCreation } from './storyCreation';
import type { StoryStickerDraft } from './StoryMedia';
import { storySession } from './storySession';
import {
  type StoryAction,
  refreshReveal,
  setStoryLiked,
  storyPath,
  validAction,
} from './storyActionService';
import { showStoryMenu, showStoryViewers } from './storyMenus';

const reactions = ['😂', '😮', '😍', '😢', '👏', '🔥'];
type Operation = 'like' | 'reply' | 'reaction' | 'menu' | 'viewers' | 'compose';

interface Target {
  viewer?: string;
  owner: string;
  item: HydratedStory;
  canPost: boolean;
  archive?: boolean;
  highlight?: StoryHighlightResponse;
  close: () => void;
  onProfile: (href: Href) => void;
}

/** One mounted page belongs to one reader, author and item. Never let a
 * delayed input event or a pending menu dispatch as a different reader. */
export function useStoryActions({
  viewer,
  owner,
  item,
  canPost,
  archive,
  highlight,
  close,
  onProfile,
}: Target) {
  const client = useQueryClient();
  const { t } = useTranslation();
  const [draft, setDraft] = useState('');
  const [focused, setFocused] = useState(false);
  const [reacting, setReacting] = useState(false);
  const [unsent, setUnsent] = useState(false);
  const [pending, setPending] = useState<Operation>();
  const [liked, setLiked] = useState<boolean>();
  const [openedAt] = useState(Date.now);
  const busy = useRef(false);
  const lifetime = useRef<AbortSignal | null>(null);

  useEffect(() => {
    if (!viewer) return;
    const session = storySession(viewer);
    if (!session) return;
    const controller = new AbortController();
    const stop = () => controller.abort();
    session.signal.addEventListener('abort', stop);
    lifetime.current = controller.signal;
    return () => {
      lifetime.current = null;
      session.signal.removeEventListener('abort', stop);
      session.onClosed();
      stop();
    };
  }, [viewer]);

  const own = viewer === owner;
  // The reel drops expired entries. Check the deadline again at dispatch.
  const live = !highlight && !archive && Date.parse(item.expiresAt) > openedAt;
  const reader = !!viewer && live && !own;
  const canReply = reader && canPost;
  const canSeeViewers = own && live && item.viewerCount !== undefined;
  const canManage = own && canPost && (archive || live || highlight?.isOwn);

  async function run(operation: Operation, request: (action: StoryAction) => Promise<void>) {
    const signal = lifetime.current;
    if (!viewer || busy.current || !signal || signal.aborted) return;
    if (!archive && !highlight && !(Date.parse(item.expiresAt) > Date.now())) return;
    const action = { viewer, owner, item, signal, client };
    if (!validAction(action)) return;
    busy.current = true;
    setPending(operation);
    try {
      await request(action);
    } catch {
      if (!validAction(action)) return;
      if (operation === 'reply') setUnsent(true);
      else toast(t('stories.actionFailed'), { type: 'error' });
    } finally {
      busy.current = false;
      if (validAction(action)) {
        setPending(undefined);
        setLiked(undefined);
      }
    }
  }

  const more = () =>
    run('menu', async (action) => {
      if (archive || highlight) {
        await ownStoryActions(action.viewer, item, client, highlight, close);
      } else {
        await showStoryMenu(action, close);
      }
    });

  const viewers = () =>
    run('viewers', async (action) => {
      const href = await showStoryViewers(action);
      if (href && validAction(action)) onProfile(href);
    });

  const like = () =>
    run('like', async (action) => {
      setLiked(!item.liked);
      await setStoryLiked(action, !item.liked);
    });

  // Keep the page still even if opening the native picker backgrounds the
  // viewer and unmounts the sticker that originally held playback.
  const compose = (seed: StoryStickerDraft) =>
    run('compose', async (action) => {
      const available =
        seed.kind === 'answer'
          ? own &&
            item.overlays.some(
              (layer) =>
                layer.kind === 'question' &&
                !layer.question?.answer &&
                layer.text === seed.question,
            )
          : item.overlays.some(
              (layer) =>
                layer.kind === 'add_yours' &&
                layer.id === seed.overlayId &&
                layer.text === seed.prompt,
            );
      if (available) await storyCreation.fromSticker(action.viewer, seed);
    });

  const send = (emoji?: string) => {
    const text = draft.trim();
    if (emoji) {
      const offered =
        reactions.includes(emoji) ||
        item.overlays.some((layer) => layer.kind === 'emoji' && layer.text === emoji);
      if (!offered || !emoji.trim() || emoji.length > 16 || /[\p{L}\p{N}]/u.test(emoji)) return;
    } else if (!text || text.length > MAX_STORY_TEXT_LENGTH) return;
    return run(emoji ? 'reaction' : 'reply', async (action) => {
      const path = storyPath(item.id);
      if (emoji) {
        await authenticatedClient.post(`${path}/reactions`, { emoji }, { signal: action.signal });
      } else {
        setUnsent(false);
        await authenticatedClient.post(`${path}/replies`, { text }, { signal: action.signal });
      }
      if (!validAction(action)) return;
      if (!emoji) {
        setDraft('');
        setFocused(false);
      }
      toast(t(emoji ? 'stories.reactionSent' : 'stories.replySent'), { type: 'success' });
      try {
        await refreshReveal(action);
      } catch {
        // Keep withheld media covered until the reader can fetch it again.
      }
    });
  };

  const sending = pending === 'reply';
  return {
    compose: viewer && canPost && live && storyCreation ? compose : undefined,
    pending: !!pending,
    menu: pending === 'menu' || pending === 'viewers',
    paused: Boolean(focused || draft || (canReply && reacting)),
    unsent,
    controls: {
      onMore: canManage || reader ? more : undefined,
      viewerCount: canSeeViewers ? item.viewerCount : undefined,
      onViewers: canSeeViewers ? viewers : undefined,
      liked: reader ? (liked ?? item.liked) : undefined,
      onLike: reader ? like : undefined,
      replyValue: canReply ? draft : undefined,
      replyMaxLength: MAX_STORY_TEXT_LENGTH,
      replySending: sending,
      onReplyFocusChange: canReply ? setFocused : undefined,
      reactionPickerOpen: canReply && reacting,
      onReactionPickerChange: canReply ? setReacting : undefined,
      onReplyChange: canReply
        ? (text: string) => {
            if (!sending) {
              setUnsent(false);
              if (text) setReacting(false);
              setDraft(text.slice(0, MAX_STORY_TEXT_LENGTH));
            }
          }
        : undefined,
      onReplySend: canReply && draft.trim() && !pending ? () => send() : undefined,
      reactions: canReply && !draft ? reactions : undefined,
      onReact: canReply && !draft && !pending ? (emoji: string) => send(emoji) : undefined,
    },
  };
}
