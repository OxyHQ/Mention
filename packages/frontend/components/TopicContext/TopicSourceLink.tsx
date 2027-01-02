import { Button } from '@oxy.so/bloom/button';
import { StyleSheet, Text, type TextStyle } from 'react-native';

// Source titles can fill several lines. Bloom's web Button normally keeps its
// label on one line, and its native label does not shrink.
const WRAPPING_LABEL = {
  flexShrink: 1,
  minWidth: 0,
  whiteSpace: 'normal',
  overflowWrap: 'anywhere',
} as TextStyle;

function isSourceUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function TopicSourceLink({ url, label }: { url: string; label: string }) {
  if (!isSourceUrl(url)) return <Text className="max-w-full text-sm text-foreground">{label}</Text>;
  return (
    <Button
      href={url}
      target="_blank"
      size="sm"
      appearance="plain"
      style={styles.link}
      textStyle={WRAPPING_LABEL}
    >
      {label}
    </Button>
  );
}

const styles = StyleSheet.create({
  link: { maxWidth: '100%', flexShrink: 1, minWidth: 0 },
});
