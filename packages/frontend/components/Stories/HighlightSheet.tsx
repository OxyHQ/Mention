import { lazy, useRef, useState } from 'react';
import { Pressable, Text, View, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import {
  MAX_STORY_HIGHLIGHTS,
  MAX_STORY_HIGHLIGHT_ITEMS,
  MAX_STORY_HIGHLIGHT_TITLE_LENGTH,
  type HydratedStory,
  type HydratedStoryHighlight,
} from '@mention/shared-types/story';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import { Button } from '@oxy.so/bloom/button';
import { useDialogHeader } from '@oxy.so/bloom/dialog';
import { OxyAdd } from '@oxy.so/bloom/icons/OxyAdd';
import { RiImageAddLine } from '@oxy.so/bloom/icons/RiImageAddLine';
import { ScrollArea } from '@oxy.so/bloom/layout';
import { Loading } from '@oxy.so/bloom/loading';
import { formatGregorian, useBloomLocale } from '@oxy.so/bloom/locale';
import { TextField, TextFieldInput } from '@oxy.so/bloom/text-field';
import { useTheme } from '@oxy.so/bloom/theme';
import { toast } from '@oxy.so/bloom/toast';
import { useCanPost } from '@/hooks/useCanPost';
import { usePublicationContinuation } from '@/hooks/usePublicationContinuation';
import { ArchivePicker } from './lazyArchive';
import { StoryThumbnail } from './StoryThumbnail';
import { HighlightCover } from './HighlightCover';
import type { HighlightDraft } from './openHighlightSheet';
import {
  type HighlightCover as Cover,
  highlightFields,
  orderedStories,
  readHighlight,
  saveHighlight,
  useStoryHighlights,
  useStoryReader,
} from './highlightService';

import { publicImages } from './coverLibrary';
const HighlightImages = lazy(() => import('./HighlightImages'));

type Props = {
  viewer: string;
  draft: HighlightDraft;
  signal: AbortSignal;
  onClose: () => void;
};

export default function HighlightSheet(props: Props) {
  const { user, canUsePrivateApi } = useAuth();
  const live = useStoryReader();
  const canPost = useCanPost();
  const { t } = useTranslation();
  if (
    !canUsePrivateApi ||
    !canPost ||
    props.signal.aborted ||
    user?.id !== props.viewer ||
    live !== props.viewer
  ) {
    return <Button onPress={props.onClose}>{t('common.back')}</Button>;
  }
  return <Editor {...props} />;
}

function Editor({ viewer, draft, signal, onClose }: Props) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { oxyServices } = useAuth();
  const { height } = useWindowDimensions();
  const { capture, isMounted } = usePublicationContinuation();
  const { highlight, items } = draft;
  const [step, setStep] = useState<'add' | 'stories' | 'details' | 'files'>(
    draft.add ? 'add' : 'stories',
  );
  const [selected, setSelected] = useState(items);
  const [title, setTitle] = useState(highlight?.title ?? t('stories.highlights'));
  const [cover, setCover] = useState<Cover>({
    storyId: highlight?.coverStoryId,
    mediaId: highlight?.coverMediaId,
    url: highlight?.coverMediaId ? highlight.coverUrl : undefined,
  });
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const fields = highlightFields(title, selected, cover);

  const save = async (adding?: HydratedStoryHighlight) => {
    const current = capture();
    if (!current || working.current || signal.aborted || !fields) return;
    working.current = true;
    setBusy(true);
    let done = false;
    try {
      if (adding) {
        const detail = await readHighlight(viewer, viewer, adding.id, signal);
        if (signal.aborted || !current()) return;
        const story = items[0];
        if (detail.items.some((item) => item.id === story.id)) {
          toast(t('stories.highlight.alreadyIn', { title: adding.title }));
          return;
        }
        const storyIds = orderedStories([...detail.items, story]).map((item) => item.id);
        if (storyIds.length > MAX_STORY_HIGHLIGHT_ITEMS) {
          toast(t('stories.highlight.saveFailed'), { type: 'error' });
          return;
        }
        await saveHighlight(client, viewer, signal, {
          action: 'update',
          id: adding.id,
          fields: { storyIds },
        });
      } else {
        const sameImage = fields.coverMediaId && fields.coverMediaId === highlight?.coverMediaId;
        if (fields.coverMediaId && !sameImage) {
          const allowed = await publicImages(oxyServices.assets, [fields.coverMediaId]);
          if (!current() || signal.aborted) return;
          if (!allowed.has(fields.coverMediaId)) {
            toast(t('stories.highlight.saveFailed'), { type: 'error' });
            return;
          }
        }
        // A PATCH has to *clear* the old kind of cover, including when the
        // story that used to be the cover was deselected.
        await saveHighlight(
          client,
          viewer,
          signal,
          highlight
            ? {
                action: 'update',
                id: highlight.id,
                fields: sameImage
                  ? { title: fields.title, storyIds: fields.storyIds }
                  : { coverMediaId: null, coverStoryId: null, ...fields },
              }
            : { action: 'create', fields },
        );
      }
      if (!current() || signal.aborted) return;
      done = true;
      if (adding) toast(t('stories.highlight.added', { title: adding.title }), { type: 'success' });
      onClose();
    } catch {
      if (current() && !signal.aborted) toast(t('stories.highlight.saveFailed'), { type: 'error' });
    } finally {
      if (!done && isMounted()) {
        working.current = false;
        setBusy(false);
      }
    }
  };
  const back = () => {
    if (working.current) return;
    if (step === 'files') setStep('details');
    else if (step === 'details') setStep('stories');
    else if (step === 'stories' && draft.add) setStep('add');
    else onClose();
  };
  const toggle = (story: HydratedStory) => {
    setSelected((previous) =>
      previous.some((item) => item.id === story.id)
        ? previous.filter(({ id }) => id !== story.id)
        : previous.length >= MAX_STORY_HIGHLIGHT_ITEMS
          ? previous
          : [...previous, story],
    );
  };
  useDialogHeader({
    title: t(
      step === 'files'
        ? 'stories.highlight.coverUpload'
        : step === 'add'
          ? 'stories.highlight.addTitle'
          : highlight
            ? 'stories.highlight.edit'
            : 'stories.highlight.newTitle',
    ),
    onBack: busy ? undefined : back,
    showClose: false,
    primaryAction:
      step === 'add' || step === 'files'
        ? undefined
        : {
            label: t(step === 'stories' ? 'stories.highlight.next' : 'common.done'),
            disabled: busy || (step === 'stories' ? !selected.length : !fields),
            loading: busy,
            onPress: () => (step === 'stories' ? setStep('details') : void save()),
          },
  });
  return (
    <View
      style={{ height: step === 'add' ? Math.min(400, height * 0.56) : height * 0.68 }}
      pointerEvents={busy ? 'none' : 'auto'}
    >
      {step === 'files' ? (
        <HighlightImages
          viewer={viewer}
          owner={signal}
          choose={(mediaId, url) => {
            setCover({ mediaId, url });
            setStep('details');
          }}
        />
      ) : step === 'add' ? (
        <Destinations viewer={viewer} busy={busy} start={() => setStep('stories')} add={save} />
      ) : step === 'stories' ? (
        <>
          <Text className="mx-4 mb-3 text-muted-foreground">
            {t('stories.highlight.selected', { count: selected.length })}
          </Text>
          <ArchivePicker viewer={viewer} selected={selected} initial={items} onSelect={toggle} />
        </>
      ) : (
        <Details
          selected={selected}
          cover={cover}
          setCover={setCover}
          title={title}
          setTitle={setTitle}
          submit={() => void save()}
          pick={() => setStep('files')}
        />
      )}
    </View>
  );
}

function Destinations({
  viewer,
  busy,
  start,
  add,
}: {
  viewer: string;
  busy: boolean;
  start: () => void;
  add: (highlight: HydratedStoryHighlight) => void;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const list = useStoryHighlights(viewer, viewer);
  return (
    <ScrollArea contentContainerStyle={{ padding: 16, gap: 14 }}>
      {(list.data?.length ?? 0) < MAX_STORY_HIGHLIGHTS && (
        <Button disabled={busy} leadingIcon={OxyAdd} onPress={start}>
          {t('stories.highlight.newTitle')}
        </Button>
      )}
      {list.isPending || busy ? <Loading accessibilityLabel={t('stories.loading')} /> : null}
      {list.isError ? (
        <Button onPress={() => void list.refetch()}>{t('common.retry')}</Button>
      ) : null}
      {list.data?.map((entry) => (
        <Pressable
          key={entry.id}
          accessibilityRole="button"
          onPress={() => add(entry)}
          accessibilityLabel={entry.title}
          disabled={busy}
          className="flex-row items-center gap-3"
        >
          <HighlightCover image={entry.coverUrl} background={entry.coverBackground} size={46} />
          <Text
            style={{ color: colors.text }}
            className="text-base font-semibold flex-1"
            numberOfLines={1}
          >
            {entry.title}
          </Text>
        </Pressable>
      ))}
    </ScrollArea>
  );
}

function Details({
  selected,
  cover,
  setCover,
  title,
  setTitle,
  submit,
  pick,
}: {
  selected: HydratedStory[];
  cover: Cover;
  setCover: (cover: Cover) => void;
  title: string;
  setTitle: (title: string) => void;
  submit: () => void;
  pick: () => void;
}) {
  const { t } = useTranslation();
  const locale = useBloomLocale();
  const { colors } = useTheme();
  const items = orderedStories(selected);
  const story = items.find(({ id }) => cover.storyId === id) ?? items[0];
  const picture = cover.mediaId
    ? cover.url
    : story.revealed === false
      ? undefined
      : story.kind === 'image'
        ? story.url
        : story.kind === 'video'
          ? story.posterUrl
          : undefined;
  return (
    <ScrollArea
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: 20, gap: 18 }}
    >
      <View className="items-center">
        <HighlightCover
          size={96}
          image={picture}
          background={cover.mediaId ? undefined : story.background}
        />
      </View>
      <TextField>
        <TextFieldInput
          label={t('stories.highlight.titleLabel')}
          value={title}
          onChangeText={setTitle}
          maxLength={MAX_STORY_HIGHLIGHT_TITLE_LENGTH}
          onSubmitEditing={submit}
          returnKeyType="done"
        />
      </TextField>
      <Text className="font-semibold text-muted-foreground">{t('stories.highlight.cover')}</Text>
      <ScrollArea horizontal scrollbar="never" contentContainerStyle={{ gap: 6 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('stories.highlight.coverUpload')}
          accessibilityState={{ selected: !!cover.mediaId }}
          onPress={pick}
          className="items-center justify-center bg-muted rounded-xl border-2 w-16"
          style={{ borderColor: cover.mediaId ? colors.primary : 'transparent' }}
        >
          {cover.mediaId && picture ? (
            <HighlightCover image={picture} size={42} />
          ) : (
            <RiImageAddLine width={26} height={26} fill={colors.text} />
          )}
        </Pressable>
        {items.map((item) => {
          const active = !cover.mediaId && story.id === item.id;
          return (
            <Pressable
              key={item.id}
              testID={`highlight-cover-${item.id}`}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={
                formatGregorian(new Date(item.createdAt), locale, { dateStyle: 'medium' }) ??
                t('stories.story')
              }
              onPress={() => setCover({ storyId: item.id })}
              className="rounded-xl border-2 w-16"
              style={{ borderColor: active ? colors.primary : 'transparent' }}
            >
              <StoryThumbnail item={item} small />
            </Pressable>
          );
        })}
      </ScrollArea>
    </ScrollArea>
  );
}
