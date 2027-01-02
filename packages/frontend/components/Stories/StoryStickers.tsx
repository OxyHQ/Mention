import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { StoryLayer, StoryLayerState } from '@mention/shared-types/story';
import { toast } from '@oxy.so/bloom/toast';
import { formatInteger, useBloomLocale } from '@oxy.so/bloom/locale';
import { StorySticker as BloomStorySticker } from '@oxy.so/bloom/chat-people';
import { subscribeToStoryStickers } from '@/lib/storyStickerEvents';
import { storyLink } from './storyLink';
import { StoryAsset } from './StoryVisual';
import type { StoryLayerProps, StoryStickerDraft } from './StoryMedia';
import {
  authorUpdate,
  canAnswerSticker,
  storyStickerSession,
  type StickerAction,
  type StickerSession,
} from './storyStickerService';

const StickerDialog = lazy(() => import('./StoryStickerDialog'));

type Panel = { layer: StoryLayer; session: StickerSession; mode: 'answer' | 'responses' | 'chain' };

/** One pending action and one pause owner for the whole visible story. No state crosses stories. */
export function useStoryStickers({
  viewer,
  owner,
  item,
  disabled,
  open,
  onStickerState,
  onReact,
  onHold,
  compose,
  canPost,
}: StoryLayerProps & { canPost: boolean }) {
  const { t } = useTranslation();
  const [openedAt] = useState(Date.now);
  const [panel, setPanel] = useState<Panel>();
  const [sliding, setSliding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [answers, setAnswers] = useState<Map<string, StoryLayerState>>(() => new Map());
  const inFlight = useRef(false);
  const session = useRef<StickerSession | null>(null);
  // A seen receipt or like can replace the story snapshot while the author is
  // reading responses. The story id keys this scope. Use its latest permissions
  // without cancelling a read on an unrelated update.
  const latest = useRef(item);
  useLayoutEffect(() => {
    latest.current = item;
  }, [item]);
  const own = !!viewer && viewer === owner;
  const enabled = !!(viewer && owner && item && !disabled);
  const hold = !!panel || sliding || busy;
  useLayoutEffect(() => {
    if (!hold || !onHold) return;
    onHold(true);
    return () => onHold(false);
  }, [hold, onHold]);
  useLayoutEffect(() => {
    if (!viewer || !owner || disabled) return;
    const current = storyStickerSession(viewer, owner, () => latest.current, canPost);
    session.current = current;
    return () => {
      current?.close();
      session.current = null;
    };
  }, [viewer, owner, disabled, canPost]);

  const commit = useCallback(
    (id: string, state: StoryLayerState) => {
      setAnswers((prev) => new Map(prev).set(id, state));
      onStickerState?.(id, state);
    },
    [onStickerState],
  );
  useEffect(() => {
    if (!own || !enabled) return;
    return subscribeToStoryStickers((author, payload) => {
      if (author !== viewer || !session.current?.active()) return;
      const patch = authorUpdate(latest.current, payload);
      if (patch) commit(patch.overlayId, patch.state);
    });
  }, [own, enabled, viewer, commit]);

  function show(layer: StoryLayer, mode: Panel['mode']) {
    const current = session.current;
    if (current?.active() && !inFlight.current) setPanel({ layer, mode, session: current });
  }
  async function perform(action: (current: StickerSession) => Promise<void>) {
    const current = session.current;
    if (!current?.active() || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await action(current);
    } catch {
      if (current.active()) toast(t('stories.actionFailed'), { type: 'error' });
    } finally {
      inFlight.current = false;
      if (current.active()) setBusy(false);
    }
  }
  const stateFor = (layer: StoryLayer) =>
    viewer ? (answers.get(layer.id) ?? layer.state) : undefined;
  function send(layer: StoryLayer, action: StickerAction) {
    if (!canAnswerSticker(layer, stateFor(layer))) return;
    return perform(async (current) => {
      const state = await current.respond(layer.id, action);
      if (!current.active()) return;
      if (action.kind === 'question') {
        setPanel(undefined);
        toast(t('stories.sticker.answerSent'), { type: 'success' });
      }
      commit(layer.id, state);
    });
  }
  const create =
    compose && canPost && enabled
      ? (draft: StoryStickerDraft) =>
          perform(async () => {
            setPanel(undefined);
            await compose(draft);
          })
      : undefined;
  const canRespond = enabled && canPost && !own && Date.parse(item?.expiresAt ?? '') > openedAt;
  const react =
    onReact && canRespond
      ? (emoji: string) =>
          perform(async () => {
            if (Date.parse(item?.expiresAt ?? '') > Date.now()) await onReact(emoji);
          })
      : undefined;
  return {
    react,
    hold,
    own,
    enabled,
    busy,
    show,
    stateFor,
    send,
    create,
    setSliding,
    canRespond,
    dialog: panel && (
      <Suspense fallback={null}>
        <StickerDialog
          {...panel}
          busy={busy}
          open={open}
          close={() => setPanel(undefined)}
          compose={create}
          answer={(text) => send(panel.layer, { kind: 'question', text })}
          hide={
            canPost
              ? (id, remaining, remove) =>
                  perform(async (current) => {
                    await current.hide(panel.layer.id, id);
                    if (!current.active()) return;
                    commit(panel.layer.id, { responders: remaining });
                    remove();
                  })
              : undefined
          }
        />
      </Suspense>
    ),
  };
}

type Controls = ReturnType<typeof useStoryStickers>;
interface StickerProps {
  layer: StoryLayer;
  controls?: Controls;
  paused: boolean;
  createdAt?: string;
  open?: StoryLayerProps['open'];
  onReveal?: () => void;
}

/** Both editor and viewer draw the same sticker. Only the active reader
 * gets callbacks. The library gets confirmed results, never a session or URL opener. */
export function StorySticker({ layer, controls, paused, createdAt, open, onReveal }: StickerProps) {
  const { t } = useTranslation();
  const locale = useBloomLocale();
  const { kind } = layer;
  if (kind === 'sticker' || kind === 'gif') return <StoryAsset layer={layer} paused={paused} />;
  const address =
    kind === 'location' && !layer.text ? { ...layer, text: layer.location?.name } : layer;
  const target = storyLink(address);
  const label =
    !layer.text?.trim() && target && 'url' in target ? new URL(target.url).host : undefined;
  const state = controls?.stateFor(layer);
  const mayAnswer = controls?.canRespond && canAnswerSticker(layer, state);
  const shared = kind === 'question' && layer.question?.answer !== undefined;
  const chain = kind === 'add_yours';
  const seeResponses =
    controls?.enabled &&
    (chain ||
      (controls.own && !shared && ['question', 'poll', 'slider', 'countdown'].includes(kind)));
  return (
    <BloomStorySticker
      layer={address}
      paused={paused}
      accessibilityLabel={label}
      createdAt={createdAt}
      locale={locale}
      state={state}
      own={controls?.own}
      interactive={!!(controls?.enabled || (open && target) || onReveal)}
      busy={controls?.busy}
      onOpen={open && target ? () => open(target) : undefined}
      onReact={kind === 'emoji' ? controls?.react : undefined}
      onVote={
        mayAnswer && kind === 'poll'
          ? (option) => controls.send(layer, { kind, option })
          : undefined
      }
      onSlide={
        mayAnswer && kind === 'slider'
          ? (value) => controls.send(layer, { kind, value })
          : undefined
      }
      onSlidingChange={controls?.setSliding}
      onAnswer={mayAnswer && kind === 'question' ? () => controls.show(layer, 'answer') : undefined}
      onRemind={
        mayAnswer && kind === 'countdown' ? (on) => controls.send(layer, { kind, on }) : undefined
      }
      onAddYours={
        chain && controls?.create && !controls.own
          ? () =>
              controls.create?.({
                kind,
                overlayId: layer.id,
                prompt: layer.text ?? '',
              })
          : undefined
      }
      onResponses={
        seeResponses ? () => controls.show(layer, chain ? 'chain' : 'responses') : undefined
      }
      onReveal={kind === 'reveal' ? onReveal : undefined}
      labels={{
        poll: t('stories.sticker.poll'),
        question: t('stories.sticker.question'),
        answer: t('stories.sticker.answer'),
        answerSent: t('stories.sticker.answerSent'),
        slider: t('stories.sticker.slider'),
        average: (value) => t('stories.sticker.average', { value }),
        countdown: t('stories.sticker.countdown'),
        ended: t('stories.sticker.ended'),
        remind: t('stories.sticker.remind'),
        unremind: t('stories.sticker.unremind'),
        addYours: t('stories.sticker.addYours'),
        responses: (count) =>
          count === undefined
            ? t('stories.sticker.responses')
            : `${t('stories.sticker.responses')} · ${formatInteger(count, locale)}`,
        react: (emoji) => t('stories.sticker.react', { emoji }),
        send: t('common.send'),
        reveal: t('stories.reveal'),
        develop: t('stories.reveal'),
      }}
    />
  );
}
