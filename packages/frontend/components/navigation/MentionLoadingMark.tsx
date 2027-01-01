import { TraceMark, type TraceDrawing } from '@oxy.so/bloom/loading';
import type { SharedValue } from 'react-native-reanimated';
import { MENTION_OUTLINE, MENTION_VIEW_BOX } from '@/assets/logo';

// Author each stroke in the resting mark's coordinates. The dot is a separate
// pen lift. Its round ends meet without connecting it to the downstroke.
const drawing: TraceDrawing = {
  viewBox: MENTION_VIEW_BOX,
  outline: MENTION_OUTLINE,
  strokeWidth: 8,
  strokes: [
    {
      path: 'M4,70 C8.5,57.5 19,32.5 30,14.2 C33,9 36,4.2 38.6,4.2 C41,4.2 40.2,8.5 39.3,12.5 C37.3,25 31.2,50 28.7,63.2 C28.1,66.9 31.2,67.6 33.4,64.5 C40,55 47.5,43.6 54.4,37 C58.5,33.2 63.4,32.6 63.4,39.6 L63.3,58.2',
      length: 210.941,
    },
    { path: 'M63.6,70.1 L63.6,70.12', length: 0.02 },
  ],
};

export function MentionLoadingMark({
  size,
  color,
  accentColor,
  refreshing,
  progress,
}: {
  size: number;
  color: string;
  accentColor: string;
  refreshing: boolean;
  progress?: SharedValue<number>;
}) {
  return (
    <TraceMark
      drawing={drawing}
      size={size}
      color={color}
      accentColor={accentColor}
      progress={progress}
      refreshing={refreshing}
    />
  );
}
