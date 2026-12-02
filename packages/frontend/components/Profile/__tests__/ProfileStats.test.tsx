import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { ProfileActivityStats, ProfileStats } from '../ProfileStats';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const BASE_PROPS: React.ComponentProps<typeof ProfileStats> = {
  followingCount: 1,
  followerCount: 2,
  postsCount: 3,
  aboutHref: null,
  followingHref: null,
  followersHref: null,
  onPostsPress: jest.fn(),
};

const ACTIVITY_PROPS: React.ComponentProps<typeof ProfileActivityStats> = {
  boostsCount: 4,
  repliesCount: 5,
  onRepostsPress: jest.fn(),
  onRepliesPress: jest.fn(),
};

async function renderedText(element: React.ReactElement): Promise<string[]> {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(element);
  });
  const text = renderer.root
    .findAll((node) => String(node.type) === 'Text', { deep: true })
    .flatMap((node) => node.children)
    .filter((child): child is string => typeof child === 'string');
  act(() => renderer.unmount());
  return text;
}

describe('ProfileStats reputation', () => {
  it('renders a compact Oxy reputation total for people', async () => {
    const text = await renderedText(
      <ProfileActivityStats {...ACTIVITY_PROPS} reputationTotal={1234} />,
    );

    expect(text).toContain('1.2K');
    expect(text).toContain('profile.stats.reputation');
  });

  it('shows nothing for zero or unknown reputation instead of a placeholder', async () => {
    for (const reputationTotal of [0, undefined]) {
      const text = await renderedText(
        <ProfileActivityStats {...ACTIVITY_PROPS} reputationTotal={reputationTotal} />,
      );

      expect(text).not.toContain('--');
      expect(text).not.toContain('profile.stats.reputation');
    }
  });

  it('does not add a reputation stat for channels', async () => {
    const text = await renderedText(<ProfileActivityStats {...ACTIVITY_PROPS} />);

    expect(text).not.toContain('profile.stats.reputation');
  });
});

describe('ProfileStats follow-graph totals', () => {
  it('renders a real zero', async () => {
    const text = await renderedText(<ProfileStats {...BASE_PROPS} followerCount={0} />);

    expect(text).toContain('0');
    expect(text).toContain('profile.followers');
  });

  it('hides a total that is unknown instead of rendering 0', async () => {
    const text = await renderedText(
      <ProfileStats {...BASE_PROPS} followerCount={undefined} followingCount={undefined} />,
    );

    expect(text).not.toContain('profile.followers');
    expect(text).not.toContain('profile.following');
    expect(text).toContain('profile.stats.posts');
  });
});

describe('ProfileStats join date', () => {
  it('renders the year below Joined at the end of the main stats', async () => {
    const text = await renderedText(
      <ProfileStats {...BASE_PROPS} createdAt="2023-01-01T00:00:00.000Z" />,
    );

    expect(text).toEqual([
      'profile.followers',
      '2',
      'profile.following',
      '1',
      'profile.stats.posts',
      '3',
      'profile.joined',
      '2023',
    ]);
  });

  it('omits Joined when the registration date is missing or invalid', async () => {
    for (const createdAt of [undefined, 'not-a-date']) {
      const text = await renderedText(<ProfileStats {...BASE_PROPS} createdAt={createdAt} />);

      expect(text).not.toContain('profile.joined');
    }
  });
});
