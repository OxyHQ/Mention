import type React from 'react';
import { useEffect, useState, useCallback } from 'react';
import { View, Text, RefreshControl } from 'react-native';
import { useRouter } from '@/lib/navigation/router';
import { useAuth } from '@oxy.so/services/ui/client';
import { Button } from '@oxy.so/bloom/button';
import { RiAddLine } from '@oxy.so/bloom/icons/RiAddLine';
import { RiBroadcastLine } from '@oxy.so/bloom/icons/RiBroadcastLine';
import { RiCalendarLine } from '@oxy.so/bloom/icons/RiCalendarLine';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen, ScreenScrollView } from '@oxy.so/bloom/screen';
import { Text as BloomText } from '@oxy.so/bloom/typography';

import { EmptyState } from '@/components/common/EmptyState.bloom';
import { RoomsListSkeleton } from '@/components/rooms/RoomsListSkeleton.bloom';
import RoomCard from '@/components/RoomCard';
import { SEO } from '@/components/SEO';

import { createTokenStyles, useTheme } from '@oxy.so/bloom/theme';
import { useRoomUsers } from '@/hooks/useRoomUsers';
import { useLiveRoom } from '@/context/LiveRoomContext';
import { roomsService, type Room } from '@/lib/syraApi';
import { logger } from '@oxy.so/core/logger';
import { presentSheet } from '@/utils/sheet';
import { useTranslation } from 'react-i18next';
import { LIVE_INDICATOR_COLOR, LIVE_INDICATOR_FOREGROUND_COLOR } from '@/styles/colors';
import { CreateRoomSheet } from '@/components/rooms/CreateRoomSheet';
import { SignInRequired } from '@/components/common/SignInRequired.bloom';
import { toElement, Embed } from '@oxy.so/bloom-language/core';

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

const LiveRoomsScreen = () => {
  const router = useRouter();
  const { canUsePrivateApi } = useAuth();
  const theme = useTheme();
  const { t } = useTranslation();
  const { joinLiveRoom } = useLiveRoom();
  const [liveRooms, setLiveRooms] = useState<Room[]>([]);
  const [scheduledRooms, setScheduledRooms] = useState<Room[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasFetched, setHasFetched] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const loadRooms = useCallback(async () => {
    if (!canUsePrivateApi) return;
    try {
      setLoading(true);
      setLoadFailed(false);
      const [live, scheduled] = await Promise.all([
        roomsService.getRooms('live'),
        roomsService.getRooms('scheduled'),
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
  }, [canUsePrivateApi]);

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
  const showSkeleton = loading && !hasFetched;
  // A failed refresh keeps the rooms already on screen; the error state only
  // takes over when there is nothing left to show.
  const showError = loadFailed && !hasRooms;

  const body = showSkeleton ? (
    toElement(RoomsListSkeleton())
  ) : showError ? (
    toElement(
      EmptyState({
        illustration: 'offline',
        error: {
          title: t('agora.loadRoomsFailedTitle', { defaultValue: "Couldn't load rooms" }),
          message: t('agora.loadRoomsFailedMessage', {
            defaultValue: 'Check your connection and try again.',
          }),
          onRetry: loadRooms,
        },
        containerStyle: { paddingVertical: 48, paddingHorizontal: 20 },
      }),
    )
  ) : !hasRooms ? (
    toElement(
      EmptyState({
        title: 'No rooms available',
        subtitle: 'Create a room to start a live audio conversation or schedule one for later',
        illustration: 'rooms',
        action: {
          label: t('agora.createRoom'),
          onPress: openCreateSheet,
        },
        containerStyle: { paddingVertical: 48, paddingHorizontal: 20 },
      }),
    )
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
                <RiBroadcastLine width={18} height={18} fill={LIVE_INDICATOR_FOREGROUND_COLOR} />
              </View>
            }
            title={t('agora.liveNow')}
            subtitle="Join the conversation"
          />
          {liveRooms.map((room) => (
            <RoomCard key={room._id} room={room} onPress={() => joinLiveRoom(room._id)} />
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
                  leadingIcon={RiAddLine}
                  onPress={openCreateSheet}
                >
                  Create
                </Button>
              ) : undefined
            }
          />
        }
      >
        {toElement(
          SignInRequired({
            children: Embed(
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
                {body}
              </ScreenScrollView>,
            ),
            label: t('agora.signInRequired', { defaultValue: 'Sign in to join live rooms' }),
            description: t('agora.signInRequiredDesc', {
              defaultValue:
                'Live audio conversations, and the rooms you host, appear here once you sign in.',
            }),
          }),
        )}
      </Screen>
    </>
  );
};

export default LiveRoomsScreen;
