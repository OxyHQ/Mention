import { useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen, ScreenScrollView } from '@oxy.so/bloom/screen';
import type { TFunction } from 'i18next';
import type {
  CommunityNoteRating,
  CommunityNoteStatus,
  CommunityNoteSummary,
  HydratedPostSummary,
} from '@mention/shared-types';
import { Tabs, TabsTrigger } from '@oxy.so/bloom/tabs';
import { EmptyState } from '@/components/common/EmptyState';
import PostItem from '@/components/Feed/PostItem';
import { useOpenPostEngagement } from '@/components/Post/postEngagementContext';
import { CommunityNoteCard } from './CommunityNoteCard';
import { useCommunityNoteSheets, type CommunityNoteWriteHandlers } from './useCommunityNoteSheets';

/** A note together with the post it is about. */
export interface CommunityNoteEntry {
  post: HydratedPostSummary;
  note: CommunityNoteSummary;
}

type TabId = 'rate' | 'ratings' | 'notes';

/**
 * What became of a note the viewer wrote.
 *
 * All four of CrowdSource's statuses are named, including the two a reader never
 * sees. A writer whose note was rated unhelpful is told so plainly: the status
 * is an outcome of how it was rated, not a judgement of them, and leaving them
 * to guess from a note that simply never appears would be worse.
 */
function statusLabel(status: CommunityNoteStatus, t: TFunction): string {
  switch (status) {
    case 'shown':
      return t('communityNotes.hub.statusShown', { defaultValue: 'Shown on the post' });
    case 'not_shown':
      return t('communityNotes.hub.statusNotShown', {
        defaultValue: 'Not shown — raters did not find it helpful',
      });
    case 'withdrawn':
      return t('communityNotes.hub.statusWithdrawn', { defaultValue: 'You took this note back' });
    default:
      return t('communityNotes.hub.statusNeedsRatings', { defaultValue: 'Needs more ratings' });
  }
}

interface CommunityNotesScreenProps {
  /** Notes waiting for this reader's rating. */
  toRate: CommunityNoteEntry[];
  /** Notes this reader rated. */
  rated: CommunityNoteEntry[];
  /** Notes this reader wrote. */
  written: CommunityNoteEntry[];
  handlers?: CommunityNoteWriteHandlers;
}

/**
 * The community-notes hub: rate notes, your ratings, your notes. Data comes from
 * the caller — CrowdSource owns every list here.
 */
export function CommunityNotesScreen({
  toRate,
  rated,
  written,
  handlers,
}: CommunityNotesScreenProps) {
  const { t } = useTranslation();
  const openPostEngagement = useOpenPostEngagement();
  const [tab, setTab] = useState<TabId>('rate');
  // Ratings made on this screen, so a rated note moves out of the queue at once.
  const [localRatings, setLocalRatings] = useState<Record<string, CommunityNoteRating>>({});
  const sheets = useCommunityNoteSheets(handlers);

  const withLocal = (entry: CommunityNoteEntry): CommunityNoteEntry =>
    localRatings[entry.note.id]
      ? { ...entry, note: { ...entry.note, viewerRating: localRatings[entry.note.id] } }
      : entry;

  const queue = toRate.map(withLocal).filter((entry) => !entry.note.viewerRating);
  const ratedNow = toRate.map(withLocal).filter((entry) => entry.note.viewerRating);
  const entries = tab === 'rate' ? queue : tab === 'ratings' ? [...ratedNow, ...rated] : written;

  const intro = {
    rate: t('communityNotes.hub.rateIntro', {
      defaultValue:
        'Decide if the community notes on these posts are helpful. Ratings are anonymous.',
    }),
    ratings: t('communityNotes.hub.ratingsIntro', {
      defaultValue: "Notes you've rated. Ratings can't be changed.",
    }),
    notes: t('communityNotes.hub.notesIntro', {
      defaultValue: "Notes you've written, and whether they are shown yet.",
    }),
  }[tab];

  const empty = {
    rate: t('communityNotes.hub.rateEmpty', {
      defaultValue: 'No notes need your rating right now',
    }),
    ratings: t('communityNotes.hub.ratingsEmpty', {
      defaultValue: "You haven't rated any notes yet",
    }),
    notes: t('communityNotes.hub.notesEmpty', {
      defaultValue: "You haven't written any notes yet",
    }),
  }[tab];

  return (
    <Screen
      header={
        <PageHeader
          title={t('communityNotes.hub.title', { defaultValue: 'Community notes' })}
          backLabel={t('common.back', { defaultValue: 'Back' })}
          accessory={
            <Tabs value={tab} onValueChange={(id) => setTab(id as TabId)} variant="underline">
              {[
                {
                  id: 'rate',
                  label: t('communityNotes.hub.tabRate', { defaultValue: 'Rate notes' }),
                },
                {
                  id: 'ratings',
                  label: t('communityNotes.hub.tabRatings', { defaultValue: 'Your ratings' }),
                },
                {
                  id: 'notes',
                  label: t('communityNotes.hub.tabNotes', { defaultValue: 'Your notes' }),
                },
              ].map((tab: { id: string; label: string; count?: number }) => (
                <TabsTrigger key={tab.id} value={tab.id} label={tab.label} count={tab.count} />
              ))}
            </Tabs>
          }
        />
      }
    >
      <ScreenScrollView
        contentView
        contentContainerStyle={{ gap: 24, paddingBottom: 40, paddingTop: 16 }}
      >
        <Text className="text-foreground px-4 text-[15px] leading-5">{intro}</Text>
        {entries.length === 0 ? (
          <EmptyState
            title={empty}
            subtitle={t(
              tab === 'rate'
                ? 'emptyStates.notesToRate'
                : tab === 'ratings'
                  ? 'emptyStates.notesRated'
                  : 'emptyStates.notesWritten',
            )}
            illustration={tab === 'ratings' ? 'activity' : 'writing'}
            action={
              tab === 'ratings'
                ? {
                    label: t('communityNotes.hub.tabRate', { defaultValue: 'Rate notes' }),
                    onPress: () => setTab('rate'),
                  }
                : undefined
            }
          />
        ) : (
          entries.map(({ post, note }) => (
            <View key={note.id} className="border-border gap-3 border-b pb-6">
              <View className="px-4">
                <PostItem post={post} isNested openPostEngagement={openPostEngagement} />
              </View>
              <View className="px-4">
                <CommunityNoteCard
                  note={note}
                  variant="rate"
                  onRate={
                    tab === 'notes' || !sheets.canRate
                      ? undefined
                      : (rating) =>
                          sheets.openRateReasons(note, rating, (done) =>
                            setLocalRatings((current) => ({ ...current, [note.id]: done })),
                          )
                  }
                />
                {tab === 'notes' ? (
                  <Text className="text-muted-foreground mt-2 text-[13px]">
                    {statusLabel(note.status, t)}
                  </Text>
                ) : null}
              </View>
            </View>
          ))
        )}
      </ScreenScrollView>
    </Screen>
  );
}
