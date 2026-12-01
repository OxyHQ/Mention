import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { toElement } from '@oxy.so/bloom-language';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import {
  DetailSkeleton,
  FeedSkeleton,
  FormSkeleton,
  InsightsSkeleton,
  ListSkeleton,
  MediaGridSkeleton,
  PollSkeleton,
  SettingsSkeleton,
  VideoSkeleton,
  WatchVideoSkeleton,
} from '../ContentSkeleton.bloom';
// What the TSX placeholders handed Bloom's Skeleton, recorded from them before the move: each
// shape's kind, size and radius, in order. The `.bloom` placeholders hand Bloom the same.
import golden from './contentSkeletonShapes.golden.json';

const mockShapes: Record<string, unknown>[] = [];
jest.mock('@oxy.so/bloom/skeleton', () => {
  const record = (kind: string) => (props: Record<string, unknown>) => {
    const { width, height, borderRadius, size, testID } = props;
    const aspectRatio =
      (props.style as { aspectRatio?: number } | undefined)?.aspectRatio ?? props.aspectRatio;
    const shape: Record<string, unknown> = { kind };
    for (const [key, value] of Object.entries({
      width,
      height,
      borderRadius,
      size,
      testID,
      aspectRatio,
    }))
      if (value !== undefined) shape[key] = value;
    mockShapes.push(shape);
    return (props as { children?: React.ReactNode }).children ?? null;
  };
  return { Region: record('Region'), Box: record('Box'), Circle: record('Circle') };
});
jest.mock('@oxy.so/bloom/grid', () => ({
  ResponsiveGrid: ({ children }: { children: React.ReactNode }) => children,
}));

function shapesOf(element: React.ReactElement) {
  mockShapes.length = 0;
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    renderer = TestRenderer.create(
      <BloomThemeProvider fonts={false}>{element}</BloomThemeProvider>,
    );
  });
  act(() => renderer?.unmount());
  return [...mockShapes];
}

const cases: [keyof typeof golden, React.ReactElement][] = [
  ['FeedSkeleton', toElement(FeedSkeleton({}))],
  ['FeedSkeleton count 3', toElement(FeedSkeleton({ count: 3 }))],
  ['ListSkeleton', toElement(ListSkeleton({}))],
  ['FormSkeleton', toElement(FormSkeleton({}))],
  ['SettingsSkeleton', toElement(SettingsSkeleton({}))],
  ['PollSkeleton', toElement(PollSkeleton())],
  ['DetailSkeleton', toElement(DetailSkeleton())],
  ['MediaGridSkeleton', toElement(MediaGridSkeleton({}))],
  ['InsightsSkeleton', toElement(InsightsSkeleton())],
  ['VideoSkeleton', toElement(VideoSkeleton())],
  ['WatchVideoSkeleton', toElement(WatchVideoSkeleton({ showDetails: true }))],
  ['WatchVideoSkeleton without details', toElement(WatchVideoSkeleton({ showDetails: false }))],
];

describe('ContentSkeleton.bloom', () => {
  it.each(cases)('%s draws the TSX placeholder’s shapes', (name, element) => {
    expect(shapesOf(element)).toEqual(golden[name]);
  });
});
