import { DetailSkeleton } from '@/components/loading/ContentSkeleton';
import type React from 'react';
import { useEffect, useState, useCallback } from 'react';
import { View, Text } from 'react-native';
import { useRouter, useLocalSearchParams } from '@/lib/navigation/router';
import { useEntities } from '@oxy.so/bloom-data';
import { User as UserRecord } from '@oxy.so/services/ui/client';
import type { OxyServices, User } from '@oxy.so/core';
import { toast } from '@oxy.so/bloom/toast';
import { Avatar } from '@oxy.so/bloom/avatar';
import { AvatarGroup, type AvatarGroupItem } from '@oxy.so/bloom/avatar-group';
import { Button } from '@oxy.so/bloom/button';
import { Card } from '@oxy.so/bloom/card';
import { Divider } from '@oxy.so/bloom/divider';
import { OxyBroadcast } from '@oxy.so/bloom/icons/OxyBroadcast';
import { RiCalendarLine } from '@oxy.so/bloom/icons/RiCalendarLine';
import { OxyCheckboxCircle } from '@oxy.so/bloom/icons/OxyCheckboxCircle';
import { OxyReport } from '@oxy.so/bloom/icons/OxyReport';
import { RiLogoutBoxRLine } from '@oxy.so/bloom/icons/RiLogoutBoxRLine';
import { OxyDotsHorizontal } from '@oxy.so/bloom/icons/OxyDotsHorizontal';
import { OxyPlayFill } from '@oxy.so/bloom/icons/OxyPlayFill';
import { RiShareForwardLine } from '@oxy.so/bloom/icons/RiShareForwardLine';
import { RiStopFill } from '@oxy.so/bloom/icons/RiStopFill';
import { OxyTime } from '@oxy.so/bloom/icons/OxyTime';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@oxy.so/bloom/dropdown-menu';
import { PageFooter } from '@oxy.so/bloom/page-footer';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen, ScreenScrollView, useScreenBack } from '@oxy.so/bloom/screen';
import { Text as BloomText } from '@oxy.so/bloom/typography';
import { EmptyState } from '@/components/common/EmptyState';
import { SEO } from '@/components/SEO';
import { RadioNotice } from '@/components/rooms/RadioNotice';
import { RadioPlayer } from '@/components/rooms/RadioPlayer';

import { createTokenStyles, useTheme } from '@oxy.so/bloom/theme';
import { useRoomUsers, getDisplayName, getAvatarUrl } from '@/hooks/useRoomUsers';
import { useUserById } from '@/hooks/useCachedUser';
import { useLiveRoom } from '@/context/LiveRoomContext';
import { roomsService, type Room } from '@/lib/syraApi';
import { useAuth } from '@oxy.so/services/ui/client';
import { FollowButton } from '@/components/FollowButton';
import { useTranslation } from 'react-i18next';
import { logger } from '@oxy.so/core/logger';
import { presentSheet } from '@/utils/sheet';
import { shareLink } from '@/utils/shareLink';
import { webUrl } from '@/utils/webUrl';
import { confirmDialog } from '@/utils/alerts';
import { reportService } from '@/services/reportService';
import { ReportModal } from '@/components/report/LazyReportModal';
import { LIVE_INDICATOR_COLOR } from '@/styles/colors';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { ProfileHoverCard } from '@/components/ProfileHoverCard';
import { profileHrefForUser } from '@/components/Profile/profileRoute';

const useTextStyles = createTokenStyles(() => ({
  rowTitle: { fontSize: 16, lineHeight: 24, fontWeight: '600' },
  sectionHeading: { fontSize: 16, lineHeight: 24, fontWeight: '600', marginBottom: 12 },
  roomTitle: { fontSize: 20, lineHeight: 28, fontWeight: '700', marginBottom: 8 },
}));

/** The participant pile stays glanceable; the overflow collapses into Bloom's "+N" chip. */
const MAX_PARTICIPANT_AVATARS = 10;

/**
 * The faces for one of the room's avatar piles, read from the SDK's `User`,
 * which `useRoomUsers` warms for every participant, for only the ids the pile
 * shows.
 */
function useRoomAvatarItems(
  userIds: string[],
  oxyServices: Pick<OxyServices, 'assets'>,
): AvatarGroupItem[] {
  const profiles = useEntities(UserRecord, userIds);
  return userIds.map((userId, index) => {
    const profile = profiles[index];
    return {
      id: userId,
      uri: getAvatarUrl(profile, oxyServices),
      displayName: getDisplayName(profile, userId),
      username: profile?.username,
    };
  });
}

/** A face in a pile opens that person's profile (and, on web, its hover card links there too). */
function openRoomMember(router: ReturnType<typeof useRouter>, item: AvatarGroupItem) {
  const href = profileHrefForUser({ username: item.username });
  if (href) router.push(href);
}

/** The hover card's action — the same follow control the profile preview carries. */
function renderFollowAction(item: AvatarGroupItem) {
  return item.id ? <FollowButton userId={item.id} size="sm" /> : null;
}

const HostInfo = ({
  hostId,
  oxyServices,
}: {
  hostId: string;
  oxyServices: Pick<OxyServices, 'assets'>;
}) => {
  const textStyles = useTextStyles();
  const profile = useUserById(hostId);
  const displayName = getDisplayName(profile, hostId);
  const avatarUri = getAvatarUrl(profile, oxyServices);

  return (
    <ProfileHoverCard username={getNormalizedUserHandle(profile) ?? undefined}>
      <View className="flex-row items-center">
        <Avatar size={48} source={avatarUri} shape="squircle" />
        <View className="flex-1 ml-3">
          <BloomText style={textStyles.rowTitle}>{displayName}</BloomText>
          {profile?.username && (
            <Text className="text-sm mt-0.5 text-muted-foreground">@{profile.username}</Text>
          )}
        </View>
      </View>
    </ProfileHoverCard>
  );
};

const SectionHeading = ({ children }: { children: React.ReactNode }) => {
  const textStyles = useTextStyles();
  return <BloomText style={textStyles.sectionHeading}>{children}</BloomText>;
};

const RoomDetailScreen = () => {
  const textStyles = useTextStyles();
  const router = useRouter();
  const theme = useTheme();
  const { t } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user, oxyServices } = useAuth();
  const back = useScreenBack();
  const { joinLiveRoom } = useLiveRoom();
  const [room, setRoom] = useState<Room | null>(null);
  const [loading, setLoading] = useState(true);
  const [isJoined, setIsJoined] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);

  const loadRoom = useCallback(async () => {
    if (!id) return;
    try {
      setLoading(true);
      const data = await roomsService.getRoom(id);
      setRoom(data);
      if (data && user?.id) {
        setIsJoined(data.participants?.includes(user.id) ?? false);
      }
    } catch (error) {
      logger.warn('Failed to load room', { error });
      setRoom(null);
    } finally {
      setLoading(false);
    }
  }, [id, user?.id]);

  useEffect(() => {
    loadRoom();
  }, [loadRoom]);

  const handleStartRoom = async () => {
    if (!id || !room) return;
    setActionLoading(true);
    const success = await roomsService.startRoom(id);
    if (success) {
      joinLiveRoom(id);
    } else {
      toast('Failed to start room', { type: 'error' });
    }
    setActionLoading(false);
  };

  const handleEndRoom = async () => {
    if (!id || !room) return;
    setActionLoading(true);
    const success = await roomsService.endRoom(id);
    if (success) {
      back?.();
    } else {
      toast('Failed to end room', { type: 'error' });
    }
    setActionLoading(false);
  };

  const isLive = room?.status === 'live';
  const isScheduled = room?.status === 'scheduled';
  const isEnded = room?.status === 'ended';
  const isHost = room?.host === user?.id;
  // A direct radio room has nothing to join on LiveKit: its player is on this screen.
  const playsDirect = room?.radio?.playback === 'direct';

  const handleShareRoom = useCallback(async () => {
    if (!room) return;
    const url = webUrl(`/live-rooms/${id}`);
    await shareLink({
      title: room.title,
      url,
      copiedToast: t('widgetMenu.linkCopied'),
      errorToast: t('widgetMenu.shareFailed'),
    });
  }, [room, id, t]);

  const handleLeave = async () => {
    if (!id) return;
    const confirmed = await confirmDialog({
      title: t('agora.leaveRoomConfirmTitle', { defaultValue: 'Leave room' }),
      message: t('agora.leaveRoomConfirmMessage', {
        defaultValue: 'Are you sure you want to leave this room?',
      }),
      okText: t('agora.leaveRoom', { defaultValue: 'Leave room' }),
      cancelText: t('common.cancel', { defaultValue: 'Cancel' }),
      destructive: true,
    });
    if (!confirmed) return;
    setActionLoading(true);
    const success = await roomsService.leaveRoom(id);
    if (success) {
      setIsJoined(false);
      loadRoom();
      toast(t('agora.leftRoom', { defaultValue: 'You have left the room' }), { type: 'success' });
    } else {
      toast(t('agora.leaveRoomFailed', { defaultValue: 'Failed to leave room' }), {
        type: 'error',
      });
    }
    setActionLoading(false);
  };

  const handleReport = () => {
    if (!id) return;
    void presentSheet((surface) => (
      <ReportModal
        visible={true}
        onClose={() => surface.dismiss()}
        onSubmit={async (categories, details) => {
          surface.dismiss();
          const success = await reportService.reportRoom(id, categories, details);
          if (success) {
            toast(
              t('agora.reportThankYou', {
                defaultValue: 'Thank you for helping keep our community safe.',
              }),
              { type: 'success' },
            );
          } else {
            toast(t('agora.reportFailed', { defaultValue: 'Failed to submit report.' }), {
              type: 'error',
            });
          }
        }}
      />
    ));
  };

  // Resolve user IDs to real profiles. Hooks must run on every render, so this
  // stays above the loading / error branches.
  const allUserIds = [room?.host, ...(room?.participants || []), ...(room?.speakers || [])].filter(
    (userId): userId is string => Boolean(userId),
  );
  useRoomUsers(allUserIds);

  const participants = room?.participants ?? [];
  const speakers = room?.speakers ?? [];
  const participantItems = useRoomAvatarItems(
    participants.slice(0, MAX_PARTICIPANT_AVATARS),
    oxyServices,
  );
  const speakerItems = useRoomAvatarItems(speakers.slice(0, MAX_PARTICIPANT_AVATARS), oxyServices);

  return (
    <>
      <SEO
        title={room?.title ?? t('agora.room')}
        description={room?.description || 'Join this room'}
      />
      <Screen
        header={
          <PageHeader
            title={room ? undefined : t('agora.room')}
            backLabel={t('common.back', { defaultValue: 'Back' })}
            actions={
              room ? (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    asChild
                    label={t('common.options', { defaultValue: 'Options' })}
                  >
                    <Button
                      appearance="subtle"
                      tone="neutral"
                      iconOnly
                      leadingIcon={OxyDotsHorizontal}
                      accessibilityLabel={t('common.options', { defaultValue: 'Options' })}
                    />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent label={t('common.options', { defaultValue: 'Options' })}>
                    <DropdownMenuItem
                      leading={
                        <RiShareForwardLine width={22} height={22} fill={theme.colors.text} />
                      }
                      onPress={handleShareRoom}
                    >
                      {t('agora.shareRoom', { defaultValue: 'Share room' })}
                    </DropdownMenuItem>
                    {isJoined && !isHost ? (
                      <DropdownMenuItem
                        variant="destructive"
                        leading={
                          <RiLogoutBoxRLine width={22} height={22} fill={theme.colors.error} />
                        }
                        onPress={handleLeave}
                      >
                        {t('agora.leaveRoom', { defaultValue: 'Leave room' })}
                      </DropdownMenuItem>
                    ) : null}
                    {isHost ? null : (
                      <DropdownMenuItem
                        variant="destructive"
                        leading={<OxyReport width={22} height={22} fill={theme.colors.error} />}
                        onPress={handleReport}
                      >
                        {t('agora.reportRoom', { defaultValue: 'Report room' })}
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : undefined
            }
          />
        }
        bottomBar={
          // Actions — a live host gets Join + End side by side, hence the row.
          !loading && room ? (
            <PageFooter>
              <View className="flex-row gap-2">
                {isLive && !playsDirect && (
                  <Button
                    style={{ flex: 1 }}
                    leadingIcon={OxyBroadcast}
                    onPress={() => joinLiveRoom(id)}
                    disabled={actionLoading}
                  >
                    Join Live
                  </Button>
                )}
                {isHost && isScheduled && (
                  <Button
                    style={{ flex: 1 }}
                    leadingIcon={OxyPlayFill}
                    onPress={handleStartRoom}
                    loading={actionLoading}
                  >
                    Start Room
                  </Button>
                )}
                {!isHost && isScheduled && (
                  <Button
                    style={{ flex: 1 }}
                    appearance="subtle"
                    tone="neutral"
                    leadingIcon={OxyTime}
                    disabled
                  >
                    Room not started yet
                  </Button>
                )}
                {isHost && isLive && (
                  <Button
                    style={{ flex: 1 }}
                    tone="danger"
                    leadingIcon={RiStopFill}
                    onPress={handleEndRoom}
                    loading={actionLoading}
                  >
                    End Room
                  </Button>
                )}
                {isEnded && (
                  <Button
                    style={{ flex: 1 }}
                    appearance="subtle"
                    tone="neutral"
                    leadingIcon={OxyCheckboxCircle}
                    disabled
                  >
                    This room has ended
                  </Button>
                )}
              </View>
            </PageFooter>
          ) : undefined
        }
      >
        <ScreenScrollView>
          {loading ? (
            <DetailSkeleton />
          ) : !room ? (
            <EmptyState
              error={{
                title: t('agora.roomUnavailableTitle', { defaultValue: "Couldn't load this room" }),
                message: t('agora.roomUnavailableMessage', {
                  defaultValue: 'The room may have ended, or your connection dropped.',
                }),
                onRetry: loadRoom,
              }}
            />
          ) : (
            <>
              {/* Status */}
              <View className="px-4 pt-2 items-start">
                {isLive && (
                  <View
                    className="flex-row items-center gap-1.5 px-3 py-1.5 rounded-full"
                    style={{ backgroundColor: LIVE_INDICATOR_COLOR }}
                  >
                    <View className="w-2 h-2 rounded-full bg-white" />
                    <Text className="text-xs font-bold text-white">LIVE</Text>
                  </View>
                )}
                {isScheduled && (
                  <View className="flex-row items-center gap-1.5 px-3 py-1.5 rounded-full bg-muted">
                    <RiCalendarLine width={14} height={14} fill={theme.colors.text} />
                    <Text className="text-xs font-bold text-foreground">SCHEDULED</Text>
                  </View>
                )}
                {isEnded && (
                  <View className="flex-row items-center gap-1.5 px-3 py-1.5 rounded-full bg-muted">
                    <Text className="text-xs font-bold text-muted-foreground">ENDED</Text>
                  </View>
                )}
              </View>

              {/* Title and description */}
              <View className="px-4 pt-4">
                <BloomText style={textStyles.roomTitle}>{room.title}</BloomText>
                {room.topic && (
                  <Text className="text-base mb-2 text-muted-foreground">{room.topic}</Text>
                )}
                {room.category && (
                  <Text className="text-sm mb-2 text-muted-foreground">
                    {t(`agora.category.${room.category}`)}
                  </Text>
                )}
                {room.description && (
                  <Text className="text-[15px] leading-[22px] mt-2 text-foreground">
                    {room.description}
                  </Text>
                )}
              </View>

              {/* A station that plays straight from its own stream: the listener's app plays it, no sign-in. */}
              {room.radio?.playback === 'direct' ? <RadioPlayer radio={room.radio} /> : null}
              {room.radio ? <RadioNotice radio={room.radio} /> : null}

              {/* Host */}
              <View className="px-4 mt-6">
                <SectionHeading>Host</SectionHeading>
                <HostInfo hostId={room.host} oxyServices={oxyServices} />
              </View>

              {/* Participants */}
              <View className="px-4 mt-6">
                <SectionHeading>Participants ({participants.length})</SectionHeading>
                {participantItems.length > 0 ? (
                  <AvatarGroup
                    items={participantItems}
                    size={32}
                    max={MAX_PARTICIPANT_AVATARS}
                    total={participants.length}
                    ringColor={theme.colors.background}
                    hoverCard
                    renderItemAction={renderFollowAction}
                    onPressItem={(item) => openRoomMember(router, item)}
                  />
                ) : (
                  <Text className="text-sm text-muted-foreground">No participants yet</Text>
                )}
              </View>

              {/* Speakers */}
              {speakerItems.length > 0 && (
                <View className="px-4 mt-6">
                  <SectionHeading>Speakers</SectionHeading>
                  <AvatarGroup
                    items={speakerItems}
                    size={32}
                    max={MAX_PARTICIPANT_AVATARS}
                    total={speakers.length}
                    ringColor={theme.colors.background}
                    hoverCard
                    renderItemAction={renderFollowAction}
                    onPressItem={(item) => openRoomMember(router, item)}
                  />
                </View>
              )}

              {/* Stats */}
              {room.stats && (
                <Card
                  radius="radius-12"
                  style={{
                    marginHorizontal: 16,
                    marginTop: 24,
                    flexDirection: 'row',
                    alignItems: 'center',
                    padding: 16,
                  }}
                  appearance="outline"
                >
                  <View className="flex-1 items-center">
                    <BloomText variant="title-1-semibold">
                      {room.stats.peakListeners || 0}
                    </BloomText>
                    <BloomText
                      variant="body-2-regular"
                      style={{ marginTop: 4, color: theme.colors.textSecondary }}
                    >
                      Peak listeners
                    </BloomText>
                  </View>
                  <Divider vertical spacing={16} style={{ height: 40, alignSelf: 'center' }} />
                  <View className="flex-1 items-center">
                    <BloomText variant="title-1-semibold">{room.stats.totalJoined || 0}</BloomText>
                    <BloomText
                      variant="body-2-regular"
                      style={{ marginTop: 4, color: theme.colors.textSecondary }}
                    >
                      Total joined
                    </BloomText>
                  </View>
                </Card>
              )}
            </>
          )}
        </ScreenScrollView>
      </Screen>
    </>
  );
};

export default RoomDetailScreen;
