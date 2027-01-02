import type { ReactElement } from 'react';
import { Text } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import type { HydratedPost } from '@mention/shared-types';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import QuoteCard from '../QuoteCard';

jest.mock('react-i18next', () =>
  jest
    .requireActual<typeof import('@/test-support/catalog')>('@/test-support/catalog')
    .catalogTranslationMock(),
);
jest.mock('@/components/ui/AccountAvatar', () => ({ AccountAvatar: () => null }));

const quoted = {
  id: 'quoted',
  user: { id: 'author', username: 'alice', name: { displayName: 'Alice' } },
  content: { text: 'A quoted post' },
  // On a post nobody boosted the balance is only what the Boost button offers.
  promotionBalance: { currency: 'EUR', amount: 12.5 },
} as HydratedPost;

it('shows the amount of a boosted post while it is being quoted, and nothing otherwise', () => {
  let tree: ReactTestRenderer | undefined;
  const words = (post: HydratedPost) => {
    const card: ReactElement = (
      <BloomThemeProvider fonts={false}>
        <QuoteCard post={post} loading={false} onDismiss={jest.fn()} />
      </BloomThemeProvider>
    );
    act(() => {
      if (tree) tree.update(card);
      else tree = TestRenderer.create(card);
    });
    return tree?.root.findAllByType(Text).map(({ props }) => props.children);
  };

  expect(words(quoted)).not.toContain('€12.50');
  expect(words({ ...quoted, paidPromotion: { adId: 'boost', isDonation: true } })).toContain(
    '€12.50',
  );
  expect(tree?.root.findByProps({ testID: 'boost-amount' }).props.accessibilityLabel).toBe(
    'Boost, €12.50 received',
  );
  act(() => tree?.unmount());
});
