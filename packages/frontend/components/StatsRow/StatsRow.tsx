import { type ReactNode, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Link, type Href } from '@/lib/navigation/router';

export interface StatItemProps {
  label: string;
  value: string;
  /** Makes the stat a link to this route. */
  href?: Href | null;
  /** Makes the stat a button; with an `href` it is a link and `onPress` runs as well. */
  onPress?: () => void;
}

/**
 * One figure and its label, as the profile shows them: label above value, the
 * value underlined while hovered when the stat is interactive.
 */
export function StatItem({ label, value, href, onPress }: StatItemProps) {
  const [hovered, setHovered] = useState(false);
  const body = (
    <>
      <Text className="text-muted-foreground" style={styles.label}>
        {label}
      </Text>
      <Text className="text-foreground" style={[styles.value, hovered && styles.underlined]}>
        {value}
      </Text>
    </>
  );
  if (!href && !onPress) return <View style={styles.item}>{body}</View>;

  const trigger = (
    <Pressable
      accessibilityRole={href ? 'link' : 'button'}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={styles.item}
    >
      {body}
    </Pressable>
  );

  return href ? (
    <Link href={href} asChild>
      {trigger}
    </Link>
  ) : (
    trigger
  );
}

export interface StatsRowProps {
  children: ReactNode;
  testID?: string;
}

/** A wrapping row of {@link StatItem}s: the profile's stats and a topic context's. */
export function StatsRow({ children, testID }: StatsRowProps) {
  return (
    <View style={styles.container} testID={testID}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: 20,
    rowGap: 8,
    marginBottom: 12,
    maxWidth: '100%',
  },
  // A stat with a long label wraps it instead of widening past the row.
  item: {
    alignItems: 'flex-start',
    gap: 2,
    flexShrink: 1,
    minWidth: 0,
    maxWidth: '100%',
  },
  value: {
    fontSize: 17,
    lineHeight: 21,
    fontWeight: '700',
    maxWidth: '100%',
  },
  label: {
    fontSize: 14,
    lineHeight: 18,
    maxWidth: '100%',
  },
  underlined: {
    textDecorationLine: 'underline',
  },
});
