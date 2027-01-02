import { memo, useEffect, useRef } from 'react';
import { Animated, Easing, View } from 'react-native';
import { useTheme } from '@oxy.so/bloom/theme';

const BAR_COUNT = 4;
const REST = 0.25;

function Bar({
  index,
  active,
  height,
  color,
}: {
  index: number;
  active: boolean;
  height: number;
  color: string;
}) {
  const level = useRef(new Animated.Value(REST)).current;

  useEffect(() => {
    if (!active) {
      Animated.timing(level, { toValue: REST, duration: 180, useNativeDriver: false }).start();
      return;
    }
    // Each bar moves on its own beat, so the row reads as a level meter.
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(level, {
          toValue: 1,
          duration: 320 + index * 70,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: false,
        }),
        Animated.timing(level, {
          toValue: REST,
          duration: 320 + index * 70,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: false,
        }),
      ]),
    );
    const start = setTimeout(() => loop.start(), index * 90);
    return () => {
      clearTimeout(start);
      loop.stop();
    };
  }, [active, index, level]);

  return (
    <Animated.View
      style={{
        width: 3,
        borderRadius: 1.5,
        backgroundColor: color,
        height: level.interpolate({ inputRange: [0, 1], outputRange: [2, height] }),
      }}
    />
  );
}

/**
 * A level indicator: its bars move while audio is actually playing (`active`) and
 * rest flat otherwise, so a station that is connecting or has stopped does not look
 * like one that is on.
 */
export const LevelBars = memo(function LevelBars({
  active,
  height = 16,
  testID,
}: {
  active: boolean;
  height?: number;
  testID?: string;
}) {
  const theme = useTheme();
  const color = active ? theme.colors.primary : theme.colors.textSecondary;
  return (
    <View
      testID={testID}
      accessibilityRole="image"
      accessibilityLabel={active ? 'Audio playing' : 'No audio'}
      style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 2, height }}
    >
      {Array.from({ length: BAR_COUNT }, (_, index) => (
        <Bar key={index} index={index} active={active} height={height} color={color} />
      ))}
    </View>
  );
});
