import { Fragment } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import {
  POST_SEARCH_SORTS,
  SEARCH_UPLOAD_DATES,
  VIDEO_SEARCH_DURATIONS,
  VIDEO_SEARCH_ORIENTATIONS,
  type PostSearchVideoFilters,
} from '@mention/shared-types/search';
import { Button } from '@oxy.so/bloom/button';
import { Chip, ChipRow } from '@oxy.so/bloom/chip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@oxy.so/bloom/dropdown-menu';
import { RiFilter3Line } from '@oxy.so/bloom/icons/RiFilter3Line';
import { OxyClose } from '@oxy.so/bloom/icons/OxyClose';

const groups = [
  { id: 'uploadDate', label: 'uploadDate', options: SEARCH_UPLOAD_DATES, any: 'anyTime' },
  { id: 'duration', label: 'duration', options: VIDEO_SEARCH_DURATIONS, any: 'anyDuration' },
  {
    id: 'orientation',
    label: 'orientation',
    options: VIDEO_SEARCH_ORIENTATIONS,
    any: 'anyOrientation',
  },
  { id: 'sort', label: 'sortBy', options: POST_SEARCH_SORTS, any: null },
] as const;

/** Defaults are absent from the request and the query key, even after clearing a chip. */
export default function VideoSearchFilters({
  filters,
  onChange,
}: {
  filters: PostSearchVideoFilters;
  onChange: (filters: PostSearchVideoFilters) => void;
}) {
  const { t } = useTranslation();
  const title = t('search.videoFilters.title');
  const active = groups.filter(({ id }) => filters[id]);

  function select(group: (typeof groups)[number], value: string) {
    if (!value || value === 'relevance') {
      const next = { ...filters };
      delete next[group.id];
      onChange(next);
    } else if (group.options.some((option) => option === value)) {
      onChange({ ...filters, [group.id]: value });
    }
  }

  return (
    <View className="flex-row items-center gap-2 px-4 py-2">
      <DropdownMenu>
        <DropdownMenuTrigger asChild label={title}>
          <Button
            leadingIcon={RiFilter3Line}
            size="sm"
            tone="neutral"
            appearance={active.length ? 'subtle' : 'outline'}
          >
            {title}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent label={title} align="start">
          {groups.map((group, index) => (
            <Fragment key={group.id}>
              {index > 0 && <DropdownMenuSeparator />}
              <DropdownMenuLabel>{t(`search.videoFilters.${group.label}`)}</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={filters[group.id] ?? (group.id === 'sort' ? 'relevance' : '')}
                onValueChange={(value) => select(group, value)}
              >
                {group.any && (
                  <DropdownMenuRadioItem value="" keepOpen>
                    {t(`search.videoFilters.${group.any}`)}
                  </DropdownMenuRadioItem>
                )}
                {group.options.map((option) => (
                  <DropdownMenuRadioItem key={option} value={option} keepOpen>
                    {t(`search.videoFilters.${option}`)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {active.length > 0 && (
        <>
          <View className="min-w-0 flex-1">
            <ChipRow fadeMode="mask" accessibilityLabel={t('search.videoFilters.active')}>
              {active.map((group) => (
                <Chip
                  key={group.id}
                  selected
                  size="xl"
                  variant="subtle"
                  trailing={<OxyClose size="xs" />}
                  onPress={() => select(group, '')}
                >
                  {t(`search.videoFilters.${filters[group.id]}`)}
                </Chip>
              ))}
            </ChipRow>
          </View>
          <Button size="sm" tone="neutral" appearance="plain" onPress={() => onChange({})}>
            {t('common.clearAll')}
          </Button>
        </>
      )}
    </View>
  );
}
