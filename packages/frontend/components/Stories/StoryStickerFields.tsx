import { useState } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import {
  MAX_STORY_POLL_OPTION_LENGTH,
  STORY_POLL_MAX_OPTIONS,
  STORY_POLL_MIN_OPTIONS,
} from '@mention/shared-types/story';
import { Button } from '@oxy.so/bloom/button';
import { DatePicker, TimeField } from '@oxy.so/bloom/date-picker';
import { TextField, TextFieldInput } from '@oxy.so/bloom/text-field';
import { toast } from '@oxy.so/bloom/toast';
import { Text } from '@oxy.so/bloom/typography';
import {
  countdownEnd,
  pollOptions,
  storyAddress,
  storyTag,
  type NewLayer,
} from './storyLayerDraft';

const reactions = [
  '😍',
  '😂',
  '😮',
  '😢',
  '🔥',
  '👏',
  '🥳',
  '😎',
  '🤯',
  '💯',
  '❤️',
  '👀',
  '🙌',
  '🤔',
  '😭',
  '✨',
];

interface AddProps {
  onAdd: (layer: NewLayer) => void;
}

export function StickerField({
  label,
  value,
  setValue,
  limit,
  placeholder,
  testID = 'story-sticker-words',
}: {
  label: string;
  value: string;
  setValue: (next: string) => void;
  limit: number;
  placeholder?: string;
  testID?: string;
}) {
  return (
    <TextField>
      <TextFieldInput
        testID={testID}
        label={label}
        placeholder={placeholder}
        value={value}
        onChangeText={setValue}
        maxLength={limit}
        autoCapitalize="none"
        autoCorrect={false}
      />
    </TextField>
  );
}

export function AddButton({ onPress }: { onPress?: () => void }) {
  const { t } = useTranslation();
  return (
    <Button testID="story-sticker-done" disabled={!onPress} onPress={onPress}>
      {t('stories.create.done')}
    </Button>
  );
}

function EmojiGrid({ selected, onPick }: { selected?: string; onPick: (value: string) => void }) {
  return (
    <View className="flex-row flex-wrap justify-center gap-2">
      {reactions.map((emoji) => (
        <Button
          key={emoji}
          size="lg"
          accessibilityLabel={emoji}
          appearance={emoji === selected ? 'subtle' : 'plain'}
          pressed={selected ? emoji === selected : undefined}
          onPress={() => onPick(emoji)}
        >
          <Text style={{ fontSize: 28, lineHeight: 34 }}>{emoji}</Text>
        </Button>
      ))}
    </View>
  );
}

const pollSlots = Array.from({ length: STORY_POLL_MAX_OPTIONS }, (_, n) => `story-option-${n}`);

function PollFields({ onAdd }: AddProps) {
  const { t } = useTranslation();
  const [words, setWords] = useState('');
  const [rows, setRows] = useState<string[]>(() => Array(STORY_POLL_MIN_OPTIONS).fill(''));
  const options = pollOptions(rows);
  return (
    <>
      <StickerField
        label={t('stories.create.pollQuestion')}
        placeholder={t('stories.create.pollQuestionPlaceholder')}
        value={words}
        setValue={setWords}
        limit={80}
      />
      {rows.map((value, index) => (
        <StickerField
          key={pollSlots[index]}
          testID={pollSlots[index]}
          label={t('stories.create.pollOption', { n: index + 1 })}
          value={value}
          limit={MAX_STORY_POLL_OPTION_LENGTH}
          setValue={(next) =>
            setRows((current) => current.map((old, i) => (i === index ? next : old)))
          }
        />
      ))}
      {rows.length < STORY_POLL_MAX_OPTIONS && (
        <Button appearance="plain" onPress={() => setRows([...rows, ''])}>
          {t('stories.create.pollAdd')}
        </Button>
      )}
      <AddButton
        onPress={
          options
            ? () => onAdd({ kind: 'poll', text: words.trim() || undefined, poll: { options } })
            : undefined
        }
      />
    </>
  );
}

function CountdownFields({ onAdd }: AddProps) {
  const { t } = useTranslation();
  const [words, setWords] = useState('');
  const [today] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  });
  const [day, setDay] = useState<Date | null>(null);
  const [time, setTime] = useState<string | null>(null);
  const add = () => {
    const endsAt = countdownEnd(day, time, Date.now());
    if (!endsAt) return toast(t('stories.create.countdownWhen'), { type: 'error' });
    onAdd({ kind: 'countdown', text: words.trim(), countdown: { endsAt } });
  };
  return (
    <>
      <StickerField
        label={t('stories.create.countdownName')}
        placeholder={t('stories.create.countdownPlaceholder')}
        value={words}
        setValue={setWords}
        limit={40}
      />
      <DatePicker
        accessibilityLabel={t('stories.create.countdownDay')}
        testID="story-countdown-date"
        value={day}
        onChange={setDay}
        minDate={today}
      />
      <TimeField
        accessibilityLabel={t('compose.schedule.timeLabel')}
        testID="story-countdown-time"
        value={time}
        onChange={setTime}
      />
      <AddButton onPress={words.trim() && day && time ? add : undefined} />
    </>
  );
}

type Form =
  | 'emoji'
  | 'link'
  | 'hashtag'
  | 'poll'
  | 'question'
  | 'slider'
  | 'countdown'
  | 'addYours'
  | 'addYoursTemplate'
  | 'reveal';

export function StoryStickerFields({ page, onAdd }: AddProps & { page: Form }) {
  const { t } = useTranslation();
  const [words, setWords] = useState('');
  const [emoji, setEmoji] = useState(reactions[0]);
  if (page === 'poll') return <PollFields onAdd={onAdd} />;
  if (page === 'countdown') return <CountdownFields onAdd={onAdd} />;
  if (page === 'emoji') return <EmojiGrid onPick={(text) => onAdd({ kind: 'emoji', text })} />;
  const text = words.trim();
  const settings = {
    link: [t('stories.create.link'), t('stories.create.linkField'), 2048],
    hashtag: [t('stories.create.sticker.hashtag'), t('stories.create.hashtagPlaceholder'), 51],
    question: [t('stories.create.questionPrompt'), t('stories.create.questionPlaceholder'), 80],
    slider: [t('stories.create.sliderQuestion'), t('stories.create.sliderPlaceholder'), 80],
    addYours: [t('stories.create.prompt'), t('stories.create.addYoursPlaceholder'), 80],
    addYoursTemplate: [t('stories.create.prompt'), t('stories.create.templatePlaceholder'), 80],
    reveal: [t('stories.create.revealPrompt'), t('stories.create.revealPlaceholder'), 60],
  } as const;
  const [label, placeholder, limit] = settings[page];
  const valid =
    page === 'slider' || page === 'reveal' || (page === 'hashtag' ? storyTag(text) : text);
  const submit = () => {
    if (page === 'link') {
      const address = storyAddress(text);
      if (!address) return toast(t('stories.create.badLink'), { type: 'error' });
      return onAdd({ kind: 'link', text: address.host, url: address.href });
    }
    if (page === 'hashtag') return onAdd({ kind: 'hashtag', text: storyTag(text) });
    if (page === 'addYours' || page === 'addYoursTemplate') {
      return onAdd({
        kind: 'add_yours',
        text,
        addYours: { variant: page === 'addYours' ? 'prompt' : 'template' },
      });
    }
    if (page === 'slider')
      return onAdd({ kind: 'slider', text: text || undefined, slider: { emoji } });
    onAdd({ kind: page, text: text || undefined });
  };
  return (
    <>
      <StickerField {...{ label, placeholder, limit }} value={words} setValue={setWords} />
      {page === 'slider' && <EmojiGrid selected={emoji} onPick={setEmoji} />}
      {page === 'reveal' && (
        <Text variant="caption-1-regular">{t('stories.create.revealHint')}</Text>
      )}
      <AddButton onPress={valid ? submit : undefined} />
    </>
  );
}
