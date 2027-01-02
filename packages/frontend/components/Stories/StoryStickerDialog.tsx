import { useEffect, useState } from 'react';
import { FlatList, Pressable, View, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Avatar } from '@oxy.so/bloom/avatar';
import { Button } from '@oxy.so/bloom/button';
import { Dialog } from '@oxy.so/bloom/dialog';
import { Loading } from '@oxy.so/bloom/loading';
import { formatInteger, formatPercent, useBloomLocale } from '@oxy.so/bloom/locale';
import { Textarea } from '@oxy.so/bloom/textarea';
import { Text } from '@oxy.so/bloom/typography';
import {
  MAX_STORY_ANSWER_LENGTH,
  type StoryAddYoursEntry,
  type StoryLayer,
  type StoryStickerResponseEntry,
} from '@mention/shared-types/story';
import { StoryThumbnail } from './StoryThumbnail';
import type { StoryLayerProps, StoryStickerDraft } from './StoryMedia';
import { storyLinkAction } from './storyAudience';
import { storyProfile } from './StorySharedCard';
import { acceptsStoryAnswer, type StickerSession } from './storyStickerService';

type Entry = StoryStickerResponseEntry | StoryAddYoursEntry;
interface Props {
  layer: StoryLayer;
  mode: 'answer' | 'responses' | 'chain';
  session: StickerSession;
  busy: boolean;
  close: () => void;
  open: StoryLayerProps['open'];
  answer: (text: string) => void;
  hide?: (id: string, remaining: number, remove: () => void) => void;
  compose?: (draft: StoryStickerDraft) => void;
}

function Answer({ busy, answer }: Props) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  return (
    <View className="gap-3">
      <Textarea
        testID="story-sticker-answer"
        value={text}
        onValueChange={setText}
        label={t('stories.sticker.answer')}
        maxLength={MAX_STORY_ANSWER_LENGTH}
        showCount
        disabled={busy}
        autoFocus
      />
      <Text variant="caption-1-regular">{t('stories.sticker.answerPrivate')}</Text>
      <Button
        testID="story-sticker-send"
        disabled={busy || !acceptsStoryAnswer(text)}
        loading={busy}
        onPress={() => answer(text)}
      >
        {t('common.send')}
      </Button>
    </View>
  );
}

function Responses({
  layer,
  mode,
  session,
  busy,
  open,
  hide,
  compose,
  total,
  onTotal,
}: Props & {
  total?: number;
  onTotal: (total: number) => void;
}) {
  const { t } = useTranslation();
  const locale = useBloomLocale();
  const { height } = useWindowDimensions();
  const [rows, setRows] = useState<Entry[] | 'failed'>();
  // An author's private response list lives only in this dialog. No cross-account cache.
  useEffect(() => {
    if (rows !== undefined) return;
    let closed = false;
    const request = mode === 'chain' ? session.chain(layer.id) : session.responses(layer.id);
    void request.then(
      (data) => {
        if (!closed && session.active()) {
          setRows(data.responses);
          onTotal(data.total ?? data.responses.length);
        }
      },
      () => {
        if (!closed && session.active()) setRows('failed');
      },
    );
    return () => {
      closed = true;
    };
  }, [layer.id, mode, session, rows, onTotal]);
  if (rows === 'failed')
    return (
      <View className="gap-2">
        <Text accessibilityRole="alert">{t('stories.actionFailed')}</Text>
        <Button onPress={() => setRows(undefined)}>{t('common.retry')}</Button>
      </View>
    );
  if (!rows) return <Loading accessibilityLabel={t('common.loading')} />;
  if (!rows.length)
    return <Text>{t(mode === 'chain' ? 'stories.addYours.none' : 'stories.sticker.empty')}</Text>;

  function renderItem({ item }: { item: Entry }) {
    const { name, link } = storyProfile(item.user);
    const profile = storyLinkAction(
      open && link
        ? () => {
            if (session.active()) open(link);
          }
        : undefined,
    );
    if ('story' in item) {
      const id = item.story.id;
      if (!id || id === '.' || id === '..') return null;
      return (
        <View style={{ width: '33.33%' }} className="gap-1 p-1">
          <Pressable
            accessibilityLabel={name}
            testID={`story-chain-${id}`}
            {...storyLinkAction(
              open &&
                (() => {
                  if (session.active()) open({ href: `/stories/${encodeURIComponent(id)}` });
                }),
            )}
          >
            <StoryThumbnail item={item.story} small />
          </Pressable>
          <Pressable
            {...profile}
            testID={`story-chain-author-${id}`}
            accessibilityLabel={name}
            className="flex-row gap-1 items-center min-h-11"
          >
            <Avatar account={item.user} size="xs" />
            <Text variant="caption-1-regular" numberOfLines={1} style={{ flexShrink: 1 }}>
              {name}
            </Text>
          </Pressable>
        </View>
      );
    }
    const answer = layer.kind === 'question' ? item.text : undefined;
    const value =
      item.option !== undefined
        ? layer.poll?.options[item.option]
        : item.value !== undefined
          ? formatPercent(item.value, locale)
          : undefined;
    return (
      <View className="gap-2 py-2">
        <View className="flex-row items-center gap-2">
          <Pressable
            className="min-w-0 flex-1 flex-row items-center gap-2"
            accessibilityLabel={name}
            {...profile}
          >
            <Avatar account={item.user} size="md" />
            <Text numberOfLines={1} variant="body-semibold">
              {name}
            </Text>
          </Pressable>
          {value && <Text>{value}</Text>}
        </View>
        {answer && (
          <>
            <Text>{answer}</Text>
            <View className="flex-row flex-wrap gap-2">
              {compose && (
                <Button
                  size="sm"
                  disabled={busy}
                  testID={`story-share-answer-${item.id}`}
                  onPress={() => compose({ kind: 'answer', question: layer.text ?? '', answer })}
                >
                  {t('videos.share')}
                </Button>
              )}
              {hide && (
                <Button
                  size="sm"
                  appearance="plain"
                  disabled={busy}
                  testID={`story-hide-answer-${item.id}`}
                  onPress={() => {
                    const remaining = Math.max(0, (total ?? 1) - 1);
                    hide(item.id, remaining, () => {
                      onTotal(remaining);
                      setRows((prev) =>
                        Array.isArray(prev) ? prev.filter((row) => row !== item) : prev,
                      );
                    });
                  }}
                >
                  {t('stories.sticker.hide')}
                </Button>
              )}
            </View>
          </>
        )}
      </View>
    );
  }
  return (
    <FlatList
      style={{ maxHeight: height * 0.55 }}
      data={rows}
      numColumns={mode === 'chain' ? 3 : 1}
      renderItem={renderItem}
      keyExtractor={(entry) => ('story' in entry ? entry.story.id : entry.id)}
    />
  );
}

export default function StoryStickerDialog(props: Props) {
  const { t } = useTranslation();
  const [total, setTotal] = useState<number>();
  const locale = useBloomLocale();
  const asking = props.mode === 'answer';
  const heading = t(
    props.mode === 'chain' ? 'stories.sticker.addYours' : 'stories.sticker.responses',
  );
  const title = asking
    ? props.layer.text || t('stories.sticker.question')
    : total === undefined
      ? heading
      : `${heading} · ${formatInteger(total, locale)}`;
  return (
    <Dialog
      testID="story-sticker-dialog"
      open
      placement="center"
      title={title}
      description={asking ? undefined : props.layer.text}
      label={title}
      maxWidth={420}
      scrollable={asking}
      onClose={props.close}
    >
      {asking ? <Answer {...props} /> : <Responses {...props} total={total} onTotal={setTotal} />}
      <Button appearance="plain" onPress={props.close}>
        {t('common.close')}
      </Button>
    </Dialog>
  );
}
