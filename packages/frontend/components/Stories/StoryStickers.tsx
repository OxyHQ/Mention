import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { StoryLayer, StoryLayerState } from '@mention/shared-types/story';
import { Card } from '@oxy.so/bloom/card';
import { Button } from '@oxy.so/bloom/button';
import { Text } from '@oxy.so/bloom/typography';
import { Slider } from '@oxy.so/bloom/slider';
import { PollMessage } from '@oxy.so/bloom/message-media';
import { toast } from '@oxy.so/bloom/toast';
import {
  formatInteger,
  formatPercent,
  formatRelativeTime,
  useBloomLocale,
} from '@oxy.so/bloom/locale';
import { formatDuration } from '@/utils/formatDuration';
import type { StoryLayerProps, StoryStickerDraft } from './StoryMedia';
import {
  canAnswerSticker,
  storyStickerSession,
  type StickerAction,
  type StickerSession,
} from './storyStickerService';

export const STICKER_CARD_WIDTH = 240;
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
  function commit(id: string, state: StoryLayerState) {
    setAnswers((prev) => new Map(prev).set(id, state));
    onStickerState?.(id, state);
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
              ? (id, remove) =>
                  perform(async (current) => {
                    await current.hide(panel.layer.id, id);
                    if (current.active()) remove();
                  })
              : undefined
          }
        />
      </Suspense>
    ),
  };
}

type Controls = ReturnType<typeof useStoryStickers>;
type StickerProps = { layer: StoryLayer; controls: Controls };

function Slide({ layer, controls }: StickerProps) {
  const { t } = useTranslation();
  const locale = useBloomLocale();
  const [choice, setChoice] = useState<number>();
  const state = controls.stateFor(layer);
  const allowed = controls.canRespond && canAnswerSticker(layer, state);
  const label = layer.text || t('stories.sticker.slider');
  const average = controls.own || state?.value !== undefined ? state?.average : undefined;
  return (
    <>
      <Text variant="body-semibold">{label}</Text>
      <View className="flex-row items-center gap-2">
        <Text>{layer.slider?.emoji}</Text>
        <View className="flex-1">
          <Slider
            testID="story-slider"
            value={state?.value ?? choice ?? average ?? 0.5}
            max={1}
            step={0.01}
            keyboardStep={0.05}
            showTooltip={false}
            accessibilityLabel={label}
            formatValue={(value) => formatPercent(value, locale)}
            disabled={!allowed || controls.busy}
            onValueChange={(value) => {
              setChoice(value);
              controls.setSliding(true);
            }}
            onSlidingComplete={() => controls.setSliding(false)}
          />
        </View>
      </View>
      {average !== undefined && (
        <Text>{t('stories.sticker.average', { value: formatPercent(average, locale) })}</Text>
      )}
      {/* A keyboard step and a cancelled pan both finish a Bloom slider gesture.
          One-shot answers need an explicit confirmation. */}
      {allowed && choice !== undefined && (
        <Button
          size="sm"
          disabled={controls.busy}
          onPress={() => controls.send(layer, { kind: 'slider', value: choice })}
        >
          {t('common.send')}
        </Button>
      )}
    </>
  );
}

function Countdown({ layer, controls }: StickerProps) {
  const { t } = useTranslation();
  const locale = useBloomLocale();
  const end = Date.parse(layer.countdown?.endsAt ?? '');
  const [now, setNow] = useState(Date.now);
  const left = end - now;
  useEffect(() => {
    if (!(left > 0)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(left, left < 60000 ? 1000 : 60000));
    return () => clearTimeout(timer);
  }, [left]);
  const reminded = !!controls.stateFor(layer)?.reminded;
  return (
    <>
      <Text variant="body-semibold">{layer.text || t('stories.sticker.countdown')}</Text>
      <Text>
        {!(left > 0)
          ? t('stories.sticker.ended')
          : left < 60000
            ? formatDuration(Math.ceil(left / 1000))
            : formatRelativeTime(end, locale, { now })}
      </Text>
      {controls.canRespond && left > 0 && (
        <Button
          size="sm"
          disabled={controls.busy}
          onPress={() => controls.send(layer, { kind: 'countdown', on: !reminded })}
        >
          {reminded ? t('stories.sticker.unremind') : t('stories.sticker.remind')}
        </Button>
      )}
    </>
  );
}

function Poll({ layer, controls }: StickerProps) {
  const { t } = useTranslation();
  const state = controls.stateFor(layer);
  const voted = state?.voted !== undefined;
  const results = controls.own || voted;
  const options = layer.poll?.options ?? [];
  const question = layer.text || t('stories.sticker.poll');
  if (!results && !controls.canRespond) {
    return (
      <>
        <Text variant="body-semibold">{question}</Text>
        {options.map((option) => (
          <Text key={option}>{option}</Text>
        ))}
      </>
    );
  }
  return (
    <PollMessage
      testID="story-poll"
      question={question}
      busy={controls.busy}
      voted={voted}
      showResults={controls.own}
      formatVotes={results && state?.counts ? undefined : () => ''}
      options={options.map((label, index) => ({
        id: String(index),
        label,
        selected: state?.voted === index,
        votes: results ? state?.counts?.[index] : undefined,
      }))}
      onVote={
        results ? undefined : ([id]) => controls.send(layer, { kind: 'poll', option: Number(id) })
      }
    />
  );
}

export function StorySticker({ layer, controls }: StickerProps) {
  const { t } = useTranslation();
  const state = controls.stateFor(layer);
  const locale = useBloomLocale();
  if (layer.kind === 'emoji') {
    const emoji = layer.text;
    if (!emoji) return null;
    const face = <Text style={{ fontSize: 48, lineHeight: 60 }}>{emoji}</Text>;
    return controls.react ? (
      <Button
        testID="story-react"
        size={88}
        tone="neutral"
        iconOnly
        disabled={controls.busy}
        accessibilityLabel={t('stories.sticker.react', { emoji })}
        onPress={() => controls.react?.(emoji)}
      >
        {face}
      </Button>
    ) : (
      <View
        className="items-center justify-center rounded-full bg-background"
        style={{ width: 88, height: 88 }}
      >
        {face}
      </View>
    );
  }
  const chain = layer.kind === 'add_yours';
  const shared = layer.kind === 'question' && layer.question?.answer !== undefined;
  return (
    <Card
      testID={`story-sticker-${layer.id}`}
      style={{ padding: 12, gap: 8, width: STICKER_CARD_WIDTH, maxWidth: '100%' }}
    >
      {layer.kind === 'poll' && <Poll layer={layer} controls={controls} />}
      {layer.kind === 'slider' && <Slide layer={layer} controls={controls} />}
      {layer.kind === 'countdown' && <Countdown layer={layer} controls={controls} />}
      {layer.kind === 'question' && (
        <>
          <Text variant="body-semibold">{layer.text || t('stories.sticker.question')}</Text>
          {shared ? (
            <Text>{layer.question?.answer}</Text>
          ) : (
            controls.canRespond && (
              <>
                {state?.answered && <Text>{t('stories.sticker.answerSent')}</Text>}
                <Button
                  testID="story-question"
                  size="sm"
                  disabled={controls.busy}
                  onPress={() => controls.show(layer, 'answer')}
                >
                  {t('stories.sticker.answer')}
                </Button>
              </>
            )
          )}
        </>
      )}
      {chain && (
        <>
          <Text variant="body-semibold">{layer.text}</Text>
          {layer.music ? (
            <Text>
              {layer.music.title} · {layer.music.artist}
            </Text>
          ) : (
            layer.subtitle && <Text>{layer.subtitle}</Text>
          )}
          {controls.create && !controls.own && (
            <Button
              testID="story-add-yours"
              size="sm"
              disabled={controls.busy}
              onPress={() =>
                controls.create?.({
                  kind: 'add_yours',
                  overlayId: layer.id,
                  prompt: layer.text ?? '',
                })
              }
            >
              {t('stories.sticker.addYours')}
            </Button>
          )}
        </>
      )}
      {controls.enabled && !shared && (controls.own || chain) && (
        <Button
          testID="story-responses"
          size="sm"
          appearance="plain"
          disabled={controls.busy}
          onPress={() => controls.show(layer, chain ? 'chain' : 'responses')}
        >
          {state?.responders === undefined
            ? t('stories.sticker.responses')
            : `${t('stories.sticker.responses')} · ${formatInteger(state.responders, locale)}`}
        </Button>
      )}
    </Card>
  );
}
