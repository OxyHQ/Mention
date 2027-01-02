import type React from 'react';
import { useEffect, useState, useCallback } from 'react';
import { View, Text, RefreshControl } from 'react-native';
import { useRouter } from '@/lib/navigation/router';
import { useAuth } from '@oxy.so/services/ui/client';
import { Button } from '@oxy.so/bloom/button';
import { Chip } from '@oxy.so/bloom/chip';
import { OxyAdd } from '@oxy.so/bloom/icons/OxyAdd';
import { OxyBroadcast } from '@oxy.so/bloom/icons/OxyBroadcast';
import { RiCalendarLine } from '@oxy.so/bloom/icons/RiCalendarLine';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen, ScreenScrollView } from '@oxy.so/bloom/screen';
import { Text as BloomText } from '@oxy.so/bloom/typography';

import { EmptyState } from '@/components/common/EmptyState';
import { RoomsListSkeleton } from '@/components/rooms/RoomsListSkeleton';
import RoomCard from '@/components/RoomCard';
import { SEO } from '@/components/SEO';

import { createTokenStyles, useTheme } from '@oxy.so/bloom/theme';
import { useRoomUsers } from '@/hooks/useRoomUsers';
import { useLiveRoom } from '@/context/LiveRoomContext';
import { roomsService, type Room, type RoomCategory } from '@/lib/syraApi';
import {
  LIVE_ROOM_CATEGORIES,
  LIVE_ROOM_LANGUAGES,
  liveRoomListFilters,
} from '@/utils/liveRoomFilters';
import { logger } from '@oxy.so/core/logger';
import { presentSheet } from '@/utils/sheet';
import { useTranslation } from 'react-i18next';
import { LIVE_INDICATOR_COLOR, LIVE_INDICATOR_FOREGROUND_COLOR } from '@/styles/colors';
import { CreateRoomSheet } from '@/components/rooms/CreateRoomSheet';

const useTextStyles = createTokenStyles(() => ({
  sectionTitle: { fontSize: 20, lineHeight: 28, fontWeight: '700' },
}));

const SectionHeader = ({
  icon,
  title,
  subtitle,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle: string;
}) => {
  const textStyles = useTextStyles();
  return (
    <View className="flex-row items-center mb-3">
      <View className="mr-3">{icon}</View>
      <View className="flex-1">
        <BloomText style={textStyles.sectionTitle}>{title}</BloomText>
        <Text className="text-[13px] mt-0.5 text-muted-foreground">{subtitle}</Text>
      </View>
    </View>
  );
};

/**
 * One row of chips per filter. A chip is a toggle: picking the one already picked
 * clears it, and nothing picked means every room. The filters run on Syra.
 */
function RoomFilters({
  category,
  language,
  onCategory,
  onLanguage,
}: {
  category: RoomCategory | null;
  language: string | null;
  onCategory: (value: RoomCategory | null) => void;
  onLanguage: (value: string | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <View className="mt-3" testID="live-room-filters">
      <View
        className="flex-row flex-wrap gap-2 px-4"
        accessibilityLabel={t('agora.category.label')}
      >
        {LIVE_ROOM_CATEGORIES.map((value) => (
          <Chip
            key={value}
            selected={category === value}
            onPress={() => onCategory(category === value ? null : value)}
          >
            {t(`agora.category.${value}`)}
          </Chip>
        ))}
      </View>
      <View
        className="mt-2 flex-row flex-wrap gap-2 px-4"
        accessibilityLabel={t('agora.language.label')}
      >
        {LIVE_ROOM_LANGUAGES.map(({ code, name }) => (
          <Chip
            key={code}
            selected={language === code}
            onPress={() => onLanguage(language === code ? null : code)}
          >
            {name}
          </Chip>
        ))}
      </View>
    </View>
  );
}

const LiveRoomsScreen = () => {
  const router = useRouter();
  const { canUsePrivateApi, isAuthResolved, isPrivateApiPending } = useAuth();
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const { joinLiveRoom } = useLiveRoom();
  const [category, setCategory] = useState<RoomCategory | null>(null);
  const [language, setLanguage] = useState<string | null>(null);
  const [liveRooms, setLiveRooms] = useState<Room[]>([]);
  const [scheduledRooms, setScheduledRooms] = useState<Room[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasFetched, setHasFetched] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const loadRooms = useCallback(async () => {
    // Signed out, the list is still the public broadcasts (radio among them): nobody
    // needs an account to listen. Wait for the session to resolve so a signed-in
    // reader does not first see, then lose, the signed-out list.
    if (!isAuthResolved || isPrivateApiPending) return;
    try {
      setLoading(true);
      setLoadFailed(false);
      // Both lists honour the picked filters; the live one is also ranked with the
      // viewer's language first (`preferLanguage`), the others stay in the list.
      const filters = {
        ...liveRoomListFilters({ category, language }, i18n.language),
        ...(canUsePrivateApi ? {} : { type: 'broadcast' as const }),
      };
      const [live, scheduled] = await Promise.all([
        roomsService.getRooms('live', filters),
        roomsService.getRooms('scheduled', {
          category: filters.category,
          language: filters.language,
          type: filters.type,
        }),
      ]);
      setLiveRooms(live);
      setScheduledRooms(scheduled);
    } catch (error) {
      logger.warn('Failed to load rooms', { error });
      setLoadFailed(true);
    } finally {
      setLoading(false);
      setHasFetched(true);
      setRefreshing(false);
    }
  }, [canUsePrivateApi, isAuthResolved, isPrivateApiPending, category, language, i18n.language]);

  useEffect(() => {
    loadRooms();
  }, [loadRooms]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    loadRooms();
  }, [loadRooms]);
  const openCreateSheet = useCallback(() => {
    void presentSheet((surface) => (
      <CreateRoomSheet
        onClose={() => surface.dismiss()}
        mode="standalone"
        onRoomCreated={loadRooms}
      />
    ));
  }, [loadRooms]);

  // Resolve all host IDs to user profiles
  const allHostIds = [...liveRooms, ...scheduledRooms].map((r) => r.host).filter(Boolean);
  useRoomUsers(allHostIds);

  const hasRooms = liveRooms.length > 0 || scheduledRooms.length > 0;
  const filtered = category !== null || language !== null;
  const showSkeleton = loading && !hasFetched;
  // A failed refresh keeps the rooms already on screen; the error state only
  // takes over when there is nothing left to show.
  const showError = loadFailed && !hasRooms;

  const body = showSkeleton ? (
    <RoomsListSkeleton />
  ) : showError ? (
    <EmptyState
      sticker="offline"
      error={{
        title: t('agora.loadRoomsFailedTitle', { defaultValue: "Couldn't load rooms" }),
        message: t('agora.loadRoomsFailedMessage', {
          defaultValue: 'Check your connection and try again.',
        }),
        onRetry: loadRooms,
      }}
      containerStyle={{ paddingVertical: 48, paddingHorizontal: 20 }}
    />
  ) : !hasRooms && filtered ? (
    <EmptyState
      title={t('agora.filter.noMatchTitle')}
      subtitle={t('agora.filter.noMatchSubtitle')}
      sticker="liveRooms"
      action={{
        label: t('agora.filter.clear'),
        onPress: () => {
          setCategory(null);
          setLanguage(null);
        },
      }}
      containerStyle={{ paddingVertical: 48, paddingHorizontal: 20 }}
    />
  ) : !hasRooms ? (
    <EmptyState
      title="No rooms available"
      subtitle="Create a room to start a live audio conversation or schedule one for later"
      sticker="liveRooms"
      action={
        canUsePrivateApi
          ? {
              label: t('agora.createRoom'),
              onPress: openCreateSheet,
            }
          : undefined
      }
      containerStyle={{ paddingVertical: 48, paddingHorizontal: 20 }}
    />
  ) : (
    <>
      {liveRooms.length > 0 && (
        <View className="mt-4 px-4">
          <SectionHeader
            icon={
              <View
                className="w-9 h-9 items-center justify-center rounded-full"
                style={{ backgroundColor: LIVE_INDICATOR_COLOR }}
              >
                <OxyBroadcast width={18} height={18} fill={LIVE_INDICATOR_FOREGROUND_COLOR} />
              </View>
            }
            title={t('agora.liveNow')}
            subtitle="Join the conversation"
          />
          {liveRooms.map((room) => (
            <RoomCard
              key={room._id}
              room={room}
              // A station that plays straight from its own stream has its player on the
              // room's screen; every other live room is joined on LiveKit.
              onPress={() =>
                room.radio?.playback === 'direct'
                  ? router.push(`/live-rooms/${room._id}`)
                  : joinLiveRoom(room._id)
              }
            />
          ))}
        </View>
      )}

      {scheduledRooms.length > 0 && (
        <View className="mt-4 px-4">
          <SectionHeader
            icon={
              <View className="w-9 h-9 items-center justify-center rounded-full bg-primary">
                <RiCalendarLine width={18} height={18} fill={theme.colors.primaryForeground} />
              </View>
            }
            title={t('agora.upcoming')}
            subtitle="Scheduled rooms"
          />
          {scheduledRooms.map((room) => (
            <RoomCard
              key={room._id}
              room={room}
              onPress={() => router.push(`/live-rooms/${room._id}`)}
            />
          ))}
        </View>
      )}
    </>
  );

  return (
    <>
      <SEO title="Live Rooms" description="Join live audio conversations" />
      <Screen
        reselect={{ refresh: onRefresh }}
        header={
          <PageHeader
            title={t('agora.title')}
            actions={
              // Signed out, Syra refuses the create with a 401, and the sheet
              // gave no sign of it. The button is only offered to a reader who
              // can create; everyone else gets the sign-in prompt below.
              canUsePrivateApi ? (
                <Button
                  appearance="solid"
                  tone="accent"
                  size="sm"
                  leadingIcon={OxyAdd}
                  onPress={openCreateSheet}
                >
                  Create
                </Button>
              ) : undefined
            }
          />
        }
      >
        <ScreenScrollView
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={theme.colors.primary}
            />
          }
          contentView
          contentContainerStyle={{ paddingBottom: 24 }}
        >
          <RoomFilters
            category={category}
            language={language}
            onCategory={setCategory}
            onLanguage={setLanguage}
          />
          {body}
        </ScreenScrollView>
      </Screen>
    </>
  );
};

export default LiveRoomsScreen;
