import { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { G, Path } from 'react-native-svg';
import type { StoryDrawingStroke } from '@mention/shared-types/story';

// Authored coordinates are fractions of the whole 9:16 frame. A drawing keeps
// that reference even when the viewer resizes or a story card moves inside it.
export const STORY_CANVAS_WIDTH = 360;
const height = 640;

function path(points: number[]) {
  const x = (i: number) => points[i] * STORY_CANVAS_WIDTH;
  const y = (i: number) => points[i + 1] * height;
  let d = `M${x(0)} ${y(0)}`;
  if (points.length === 2) return `${d}h0.1`; // Round dot, including on Android.
  const last = points.length - 2;
  for (let i = 2; i < last; i += 2) {
    d += `Q${x(i)} ${y(i)} ${(x(i) + x(i + 2)) / 2} ${(y(i) + y(i + 2)) / 2}`;
  }
  return `${d}L${x(last)} ${y(last)}`;
}

/** Group consecutive highlighters so overlapping lines share one translucent film. */
function brushRuns(strokes: StoryDrawingStroke[]) {
  const runs: { first: number; translucent: boolean; strokes: StoryDrawingStroke[] }[] = [];
  for (const [first, stroke] of strokes.entries()) {
    if (stroke.points.length < 2 || stroke.points.length % 2 !== 0) continue;
    const translucent = stroke.tool === 'highlighter';
    const last = runs.at(-1);
    if (last?.translucent === translucent) last.strokes.push(stroke);
    else runs.push({ first, translucent, strokes: [stroke] });
  }
  return runs;
}

export const StoryDrawing = memo(function StoryDrawing({
  strokes,
}: {
  strokes: StoryDrawingStroke[];
}) {
  return (
    <View pointerEvents="none" aria-hidden style={StyleSheet.absoluteFill} testID="story-drawing">
      <Svg
        width="100%"
        height="100%"
        viewBox={`0 0 ${STORY_CANVAS_WIDTH} ${height}`}
        preserveAspectRatio="none"
      >
        {brushRuns(strokes).map((run) => (
          <G
            key={run.first}
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={run.translucent ? 0.5 : 1}
          >
            {run.strokes.map((stroke, offset) => {
              const d = path(stroke.points);
              const width = stroke.width * STORY_CANVAS_WIDTH;
              const key = run.first + offset;
              return stroke.tool === 'neon' ? (
                <G key={key}>
                  <Path d={d} stroke={stroke.color} strokeWidth={width * 1.8} opacity={0.6} />
                  <Path d={d} stroke="white" strokeWidth={width * 0.45} />
                </G>
              ) : (
                <Path key={key} d={d} stroke={stroke.color} strokeWidth={width} />
              );
            })}
          </G>
        ))}
      </Svg>
    </View>
  );
});
