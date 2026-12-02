import TestRenderer, { act } from 'react-test-renderer';
import { toElement } from '@oxy.so/bloom-language/core';
import { topicFollowUri } from '@/services/followGraph';
import { TopicPicker } from '../TopicPicker.bloom';

/**
 * The topic grid (Settings → Your interests, and /welcome): the catalogue's chips plus the
 * topics related to what the reader follows, a chip that follows on press, and a chip whose
 * follow target cannot be resolved reporting itself so the grid says why it is inert.
 */

type Topic = { slug: string; displayName: string };
let mockCatalogue: { data?: Topic[]; isLoading: boolean; isError: boolean; refetch: jest.Mock };
let mockRelated: { data?: { topic: Topic; score: number }[] }[];
let mockFollowed: { byUri: Map<string, { targetId: string; status: unknown }>; isReady: boolean };
let mockTargetErrors: Record<string, unknown>;
const mockFollow = jest.fn(async () => undefined);
const mockRefetch = jest.fn(async () => undefined);

jest.mock('@tanstack/react-query', () => ({
  useQuery: () => mockCatalogue,
  useQueries: () => mockRelated,
}));
jest.mock('@/hooks/useTopicFollows', () => ({
  useFollowedTopics: () => mockFollowed,
  useTopicFollowTarget: ({ slug }: { slug: string }) => ({
    targetId: mockTargetErrors[slug] ? undefined : `target-${slug}`,
    error: mockTargetErrors[slug] ?? null,
  }),
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ canUsePrivateApi: true }),
  useFollowTarget: () => ({
    isFollowing: false,
    isPending: false,
    status: { applicationMode: 'enabled' },
    follow: mockFollow,
    enableHere: jest.fn(),
    unfollow: jest.fn(),
  }),
  resolveFollowPrimaryAction: () => 'follow',
}));
jest.mock('@/services/topicService', () => ({
  topicService: { search: jest.fn(), getCategories: jest.fn(), getRelated: jest.fn() },
}));
jest.mock('@/components/loading/ContentSkeleton', () => ({ SettingsSkeleton: () => null }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string; topic?: string }) =>
      options?.topic ? `${key}:${options.topic}` : key,
  }),
}));
// Each chip is Bloom's TS Button: drawn as a host element holding its props.
jest.mock('@oxy.so/bloom/button', () => ({
  Button: (props: { children?: unknown }) =>
    jest.requireActual('react').createElement('Chip', props, props.children),
}));

const topic = (slug: string): Topic => ({ slug, displayName: `#${slug}` });

beforeEach(() => {
  jest.clearAllMocks();
  mockCatalogue = {
    data: [topic('art'), topic('music')],
    isLoading: false,
    isError: false,
    refetch: mockRefetch,
  };
  mockFollowed = {
    byUri: new Map([[topicFollowUri('art'), { targetId: 'target-art', status: {} }]]),
    isReady: true,
  };
  mockRelated = [
    {
      data: [
        { topic: topic('design'), score: 2 },
        { topic: topic('music'), score: 1 },
      ],
    },
  ];
  mockTargetErrors = {};
});

function draw(query = '') {
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    renderer = TestRenderer.create(toElement(TopicPicker({ query })));
  });
  return renderer as TestRenderer.ReactTestRenderer;
}
const chips = (renderer: TestRenderer.ReactTestRenderer) =>
  renderer.root.findAll(
    (node) =>
      (node.type as unknown) === 'Chip' &&
      String(node.props.accessibilityLabel).startsWith('settings.interests.chip'),
  );
/** The topic each chip names, read from its label (`…chipFollow:#art`). */
const named = (renderer: TestRenderer.ReactTestRenderer) =>
  chips(renderer).map((chip) => String(chip.props.accessibilityLabel).split(':')[1]);
const text = (renderer: TestRenderer.ReactTestRenderer) => JSON.stringify(renderer.toJSON());

it('draws the catalogue, then the related topics it does not already show', () => {
  const renderer = draw();
  expect(named(renderer)).toEqual(['#art', '#music', '#design']);
  // The chips' own text, not only their labels.
  expect(chips(renderer).map((chip) => chip.props.children)).toEqual(['#art', '#music', '#design']);
  expect(chips(renderer)[2].props.accessibilityLabel).toBe('settings.interests.chipFollow:#design');
  act(() => renderer.unmount());
});

it('follows the topic a chip names', () => {
  const renderer = draw();
  act(() => chips(renderer)[1].props.onPress());
  expect(mockFollow).toHaveBeenCalledTimes(1);
  act(() => renderer.unmount());
});

it('says why a chip whose follow target the server refused is inert', () => {
  mockTargetErrors = { music: new Error('refused') };
  const renderer = draw();
  expect(text(renderer)).toContain('settings.interests.followUnavailable');
  expect(chips(renderer)[1].props.disabled).toBe(true);
  act(() => renderer.unmount());
});

it('offers no related topics while searching', () => {
  const renderer = draw('mus');
  expect(named(renderer)).toEqual(['#art', '#music']);
  act(() => renderer.unmount());
});

it('shows a failed load as an error with a retry, never as an empty catalogue', () => {
  mockCatalogue = { ...mockCatalogue, data: undefined, isError: true };
  const renderer = draw();
  expect(text(renderer)).toContain('settings.interests.loadError');
  expect(chips(renderer)).toHaveLength(0);
  act(() => renderer.unmount());
});
