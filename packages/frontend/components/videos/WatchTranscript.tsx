import { useMemo, useState, useSyncExternalStore } from 'react';
import { FlatList, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button } from '@oxy.so/bloom/button';
import { Dialog } from '@oxy.so/bloom/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@oxy.so/bloom/dropdown-menu';
import { OxyClose } from '@oxy.so/bloom/icons/OxyClose';
import { RiTranslate2 } from '@oxy.so/bloom/icons/RiTranslate2';
import { Item } from '@oxy.so/bloom/item';
import { Search } from '@oxy.so/bloom/search';
import { useIsScreenNotMobile } from '@/hooks/useOptimizedMediaQuery';
import { foldSearchText } from '@/utils/foldSearchText';
import { formatDuration } from '@/utils/formatDuration';
import { useWatchCues } from './useWatchCues';
import type { WatchCaption, WatchClock } from './watchMedia';
import type { WatchCue } from './webVtt';

interface TranscriptProps {
  captions: readonly WatchCaption[];
  clock: WatchClock;
  onClose: () => void;
}

function languageTag(value: string) {
  return value.replace(/_/g, '-').toLowerCase();
}

function preferredCaption(captions: readonly WatchCaption[], locale: string) {
  const wanted = languageTag(locale);
  const base = wanted.split('-')[0];
  return (
    captions.find((track) => languageTag(track.language) === wanted) ??
    captions.find((track) => languageTag(track.language).split('-')[0] === base) ??
    captions[0]
  );
}

/** Consecutive repeats in rolling captions form one spoken line. Keep the
 * first timestamp, and fold each line just once, outside the search loop. */
function transcriptLines(cues: readonly WatchCue[]) {
  const lines: { id: string; start: number; text: string; folded: string }[] = [];
  for (const cue of cues) {
    const text = cue.text.replace(/\s+/g, ' ').trim();
    if (!text || lines.at(-1)?.text === text) continue;
    lines.push({ id: String(lines.length), start: cue.start, text, folded: foldSearchText(text) });
  }
  return lines;
}

const PAGE_SIZE = 60;

function TranscriptRows({
  url,
  query,
  clock,
  inline,
}: {
  url: string;
  query: string;
  clock: WatchClock;
  inline: boolean;
}) {
  const { t } = useTranslation();
  const { cues, retry } = useWatchCues(url);
  const duration = useSyncExternalStore(clock.subscribe, clock.duration, clock.duration);
  const lines = useMemo(() => transcriptLines(cues ?? []), [cues]);
  const wanted = foldSearchText(query.trim());
  const shown = useMemo(
    () => (wanted ? lines.filter((line) => line.folded.includes(wanted)) : lines),
    [lines, wanted],
  );
  const [limit, setLimit] = useState(PAGE_SIZE);

  if (cues === undefined)
    return (
      <Text accessibilityLiveRegion="polite" className="py-4 text-muted-foreground">
        {t('common.loading')}
      </Text>
    );
  if (!lines.length)
    return (
      <View className="items-center gap-2 py-4">
        <Text accessibilityRole="alert" className="text-center text-foreground">
          {t('watch.transcript.failed')}
        </Text>
        <Button tone="neutral" onPress={retry}>
          {t('common.retry')}
        </Button>
      </View>
    );
  if (!shown.length)
    return (
      <Text accessibilityLiveRegion="polite" className="py-4 text-muted-foreground">
        {t('watch.transcript.noMatches')}
      </Text>
    );

  function row(line: (typeof lines)[number]) {
    const time = formatDuration(line.start);
    const available = line.start < duration;
    const label = available ? t('watch.transcript.seek', { time }) : time;
    return (
      <Item
        key={line.id}
        density="compact"
        leading={
          <Text className="text-sm font-semibold tabular-nums text-muted-foreground">{time}</Text>
        }
        title={line.text}
        titleNumberOfLines={0}
        accessibilityLabel={`${label} · ${line.text}`}
        onPress={available ? () => clock.seek(line.start) : undefined}
      />
    );
  }

  // The wide layout already lives inside the page's vertical scroller.
  // Bound the initial render even for long talks. Search always sees all lines.
  if (inline)
    return (
      <View>
        {shown.slice(0, limit).map(row)}
        {shown.length > limit && (
          <Button tone="neutral" appearance="subtle" onPress={() => setLimit(limit + PAGE_SIZE)}>
            {t('common.loadMore')}
          </Button>
        )}
      </View>
    );
  return (
    <FlatList
      key={wanted}
      data={shown}
      renderItem={({ item }) => row(item)}
      keyboardShouldPersistTaps="handled"
    />
  );
}

export default function WatchTranscript({ captions, clock, onClose }: TranscriptProps) {
  const { t, i18n } = useTranslation();
  const inline = useIsScreenNotMobile();
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<string>();
  const track =
    captions.find((item) => item.url === chosen) ??
    preferredCaption(captions, i18n.language || i18n.resolvedLanguage || '');
  if (!track) return null;

  const title = t('watch.transcript.title');
  const language = t('watch.transcript.language');
  const name = track.label || track.language;
  const picker =
    captions.length > 1 ? (
      <DropdownMenu>
        <DropdownMenuTrigger asChild label={language}>
          <Button
            leadingIcon={RiTranslate2}
            size="sm"
            style={{ maxWidth: '45%' }}
            appearance="plain"
            tone="neutral"
            accessibilityLabel={`${language} · ${name}`}
          >
            {name}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent label={language}>
          <DropdownMenuRadioGroup
            value={String(captions.indexOf(track))}
            onValueChange={(index) => setChosen(captions[Number(index)]?.url)}
          >
            {captions.map((option, index) => (
              <DropdownMenuRadioItem key={option.url} value={String(index)}>
                {option.label || option.language}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null;
  const body = (
    <>
      <View className="flex-row items-center gap-2">
        <View className="min-w-0 flex-1">
          <Search
            label={t('watch.transcript.search')}
            value={query}
            onChangeText={setQuery}
            onClearText={() => setQuery('')}
            autoCapitalize="none"
            autoCorrect={false}
          />
        </View>
        {picker}
      </View>
      <TranscriptRows key={track.url} url={track.url} clock={clock} query={query} inline={inline} />
    </>
  );

  if (inline)
    return (
      <View className="gap-2 border-t border-border pt-3" testID="watch-transcript-inline">
        <View className="flex-row items-center justify-between">
          <Text accessibilityRole="header" className="text-base font-semibold text-foreground">
            {title}
          </Text>
          <Button
            iconOnly
            leadingIcon={OxyClose}
            appearance="plain"
            tone="neutral"
            accessibilityLabel={t('common.close')}
            onPress={onClose}
          />
        </View>
        {body}
      </View>
    );
  return (
    <Dialog
      open
      onClose={onClose}
      label={title}
      placement="bottom"
      header={{ title, largeTitle: false }}
      sizing="fill"
      scrollable={false}
      maxHeightRatio={0.75}
      contentPadding={0}
    >
      <View className="flex-1 gap-2 px-4 pb-4">{body}</View>
    </Dialog>
  );
}
