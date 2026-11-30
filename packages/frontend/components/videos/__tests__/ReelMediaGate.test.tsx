import { Text } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

import {
  patchPostReader,
  resetReaderState,
  revealMedia,
  useConcealedPostIds,
} from '@/stores/readerStateStore';
import { ReelMediaGate } from '../ReelMediaGate';

/**
 * A reel slide's video behind its post's warning: nothing under the cover is
 * mounted, and the reveal is the reader's own, shared with the feed.
 */
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));
jest.mock('expo-blur', () => ({
  ...jest.requireActual('expo-blur'), BlurView: () => null }));
jest.mock('@oxy.so/bloom/styles', () => ({
  ...jest.requireActual('@oxy.so/bloom/styles'), tokens: { ...jest.requireActual('@oxy.so/bloom/styles').tokens, hitSlop: { md: 8 } } }));
jest.mock('@oxy.so/bloom/icons', () => ({
  ...jest.requireActual('@oxy.so/bloom/icons'), RiEyeOffLine: () => null }));

const video = jest.fn(() => <Text>video</Text>);
function Video() {
  return video();
}

const sensitive = { id: 'p1', metadata: { isSensitive: true } };
const warned = { id: 'p2', metadata: { spoilerText: 'injury' } };
const plain = { id: 'p3', metadata: {} };

let tree: ReactTestRenderer;
function render(post: typeof sensitive | typeof warned | typeof plain) {
  act(() => {
    tree = TestRenderer.create(
      <ReelMediaGate post={post} mediaKey="m1">
        <Video />
      </ReelMediaGate>,
    );
  });
  return tree;
}
const texts = () =>
  tree.root.findAllByType(Text).map((node) => [node.props.children].flat().join(''));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  video.mockClear();
  act(() => resetReaderState());
});
afterEach(() => act(() => tree?.unmount()));

it('mounts the video of an ordinary post straight away', () => {
  render(plain);
  expect(texts()).toEqual(['video']);
});

it('mounts nothing of a sensitive video until the reader reveals it', () => {
  render(sensitive);
  expect(video).not.toHaveBeenCalled();
  expect(texts()).toContain('Sensitive content');

  act(() => tree.root.findByProps({ accessibilityRole: 'button' }).props.onPress());

  expect(texts()).toEqual(['video']);
});

it('names the content warning, and arrives open once it was opened in the feed', () => {
  render(warned);
  expect(video).not.toHaveBeenCalled();
  expect(texts()).toContain('injury');

  act(() => patchPostReader('p2', (entry) => ({ ...entry, contentWarningOpen: true })));

  expect(texts()).toEqual(['video']);
});

it('lists the posts of a reel that are still covered', () => {
  let covered: ReadonlySet<string> = new Set();
  const posts = [sensitive, warned, plain];
  function Probe() {
    covered = useConcealedPostIds(posts, () => 'm1');
    return null;
  }
  act(() => {
    tree = TestRenderer.create(<Probe />);
  });
  expect([...covered]).toEqual(['p1', 'p2']);

  act(() => revealMedia('p1', 'm1'));

  expect([...covered]).toEqual(['p2']);
});
