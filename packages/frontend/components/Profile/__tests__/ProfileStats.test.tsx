import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { ProfileStats } from '../ProfileStats';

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
    const text = await renderedText(<ProfileStats {...BASE_PROPS} reputationTotal={1234} />);

    expect(text).toContain('1.2K');
    expect(text).toContain('profile.stats.reputation');
  });

  it('keeps reputation and replies visible on channels with missing totals', async () => {
    const text = await renderedText(
      <ProfileStats
        {...BASE_PROPS}
        accountKind="channel"
        canOpenReplies={false}
        repliesCount={undefined}
      />,
    );

    const replies = text.indexOf('profile.stats.replies');
    expect(replies).toBeGreaterThanOrEqual(0);
    expect(text[replies + 1]).toBe('—');

    const index = text.indexOf('profile.stats.reputation');
    expect(index).toBeGreaterThanOrEqual(0);
    expect(text[index + 1]).toBe('—');
  });
});

describe('ProfileStats follow-graph totals', () => {
  it('renders every reported zero under its label', async () => {
    const text = await renderedText(
      <ProfileStats
        {...BASE_PROPS}
        followerCount={0}
        followingCount={0}
        postsCount={0}
        repliesCount={0}
        boostsCount={0}
        reputationTotal={0}
      />,
    );

    expect(text).toEqual([
      'profile.followers',
      '0',
      'profile.following',
      '0',
      'profile.stats.posts',
      '0',
      'profile.stats.replies',
      '0',
      'profile.stats.reposts',
      '0',
      'profile.stats.reputation',
      '0',
      'profile.joined',
      '—',
    ]);
  });

  it('keeps both follow rows visible when the origin did not report totals', async () => {
    const text = await renderedText(
      <ProfileStats {...BASE_PROPS} followerCount={undefined} followingCount={undefined} />,
    );

    expect(text.slice(0, 4)).toEqual(['profile.followers', '—', 'profile.following', '—']);
  });
});

describe('ProfileStats join date', () => {
  it('renders every value under its label, including the join year and activity', async () => {
    const text = await renderedText(
      <ProfileStats {...BASE_PROPS} createdAt="2023-01-01T00:00:00.000Z" reputationTotal={6} />,
    );

    expect(text).toEqual([
      'profile.followers',
      '2',
      'profile.following',
      '1',
      'profile.stats.posts',
      '3',
      'profile.stats.replies',
      '5',
      'profile.stats.reposts',
      '4',
      'profile.stats.reputation',
      '6',
      'profile.joined',
      '2023',
    ]);
  });

  it('keeps Joined visible when the registration date is missing or invalid', async () => {
    for (const createdAt of [undefined, 'not-a-date']) {
      const text = await renderedText(<ProfileStats {...BASE_PROPS} createdAt={createdAt} />);

      expect(text.slice(-2)).toEqual(['profile.joined', '—']);
    }
  });
});
