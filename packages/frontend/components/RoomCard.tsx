import { memo } from 'react';
import { Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Card } from '@oxy.so/bloom/card';
import { IconCircle } from '@oxy.so/bloom/icon-circle';
import { OxyArrowRightS } from '@oxy.so/bloom/icons/OxyArrowRightS';
import { OxyBroadcast } from '@oxy.so/bloom/icons/OxyBroadcast';
import { RiCalendarLine } from '@oxy.so/bloom/icons/RiCalendarLine';
import { useTheme } from '@oxy.so/bloom/theme';
import { useTranslation } from 'react-i18next';
import { openExternalLink } from '@/utils/openExternalLink';
import { LIVE_INDICATOR_COLOR, LIVE_INDICATOR_FOREGROUND_COLOR } from '@/styles/colors';

export interface RoomCardData {
  _id: string;
  title: string;
  status: 'scheduled' | 'live' | 'ended';
  topic?: string | null;
  participants?: string[];
  host: string;
  category?: string | null;
  /** Set on an official radio room; the card then says whose broadcast it is. */
  radio?: { stationName: string; licence?: { name: string; url: string } } | null;
}

interface RoomCardProps {
  room: RoomCardData;
  variant?: 'default' | 'compact';
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
}

/**
 * Lightweight room preview. Audio/LiveKit stays behind the route-level Syra
 * provider and is loaded only after this card is activated.
 */
const RoomCard = memo(function RoomCard({
  room,
  variant = 'default',
  onPress,
  style,
}: RoomCardProps) {
  const theme = useTheme();
  const { t } = useTranslation();
  const live = room.status === 'live';
  const listeners = room.participants?.length ?? 0;
  const compact = variant === 'compact';
  const disc = compact ? 34 : 40;

  return (
    <Card
      radius="radius-16"
      onPress={onPress}
      accessibilityLabel={`${room.title}, ${room.status}`}
      style={[{ padding: compact ? 12 : 16 }, style]}
      appearance="outline"
    >
      <View className="flex-row items-center gap-3">
        {/* A live room's disc is the fixed live signal; any other state sits on
            the quiet secondary surface. Both halves of the pair are overridden
            together, as `IconCircle` asks. */}
        <IconCircle
          icon={live ? OxyBroadcast : RiCalendarLine}
          size={compact ? 'sm' : 'md'}
          style={{
            width: disc,
            height: disc,
            backgroundColor: live ? LIVE_INDICATOR_COLOR : theme.colors.backgroundSecondary,
          }}
          iconStyle={{ color: live ? LIVE_INDICATOR_FOREGROUND_COLOR : theme.colors.text }}
        />
        <View className="flex-1">
          <Text className="font-semibold text-foreground" numberOfLines={1}>
            {room.title}
          </Text>
          <Text className="mt-0.5 text-xs text-muted-foreground" numberOfLines={1}>
            {live ? `${listeners} listening` : room.status}
            {room.topic ? ` · ${room.topic}` : ''}
            {room.category ? ` · ${t(`agora.category.${room.category}`)}` : ''}
          </Text>
          {room.radio ? (
            <Text className="mt-0.5 text-xs text-muted-foreground" numberOfLines={2}>
              {t('agora.radio.label', { station: room.radio.stationName })}
            </Text>
          ) : null}
          {room.radio?.licence ? (
            <Text
              className="mt-0.5 text-xs text-primary"
              numberOfLines={1}
              accessibilityRole="link"
              onPress={() => void openExternalLink(room.radio?.licence?.url ?? '')}
            >
              {t('agora.radio.licence', { licence: room.radio.licence.name })}
            </Text>
          ) : null}
        </View>
        {onPress ? (
          <OxyArrowRightS width={18} height={18} fill={theme.colors.textSecondary} />
        ) : null}
      </View>
    </Card>
  );
});

export default RoomCard;
