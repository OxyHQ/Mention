import TestRenderer, { act } from 'react-test-renderer';
import { bloomLinks } from '@/test-support/bloomLinks';
import { catalogText } from '@/test-support/catalog';
import { SignInBanner } from '../SignInBanner';

const mockSignInAccount = jest.fn();

const mockOpenExternal = jest.fn();
jest.mock('@oxy.so/bloom/hooks', () => ({
  ...jest.requireActual('@oxy.so/bloom/hooks'),
  openExternal: (href: string) => mockOpenExternal(href),
}));
jest.mock('react-i18next', () => require('@/test-support/catalog').catalogTranslationMock());
jest.mock('@oxy.so/bloom/bottom-promo', () => ({ BottomPromo: 'BottomPromo' }));
jest.mock('@/components/auth/useAccountEntry', () => ({
  useAccountEntry: () => ({ signInAccount: mockSignInAccount }),
}));

it('opens Oxy sign-in from the single-action promo', () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<SignInBanner />);
  });
  const promo = tree.root.findByType('BottomPromo' as never);
  expect(promo.props.testID).toBe('sign-in-banner');
  expect(promo.props.title).toBe(catalogText('auth.banner.title'));
  expect(promo.props.actionLabel).toBe(catalogText('auth.banner.continueWithOxy'));
  // The legal notice is part of the description, so sign-up always carries it.
  let description!: TestRenderer.ReactTestRenderer;
  act(() => {
    description = TestRenderer.create(promo.props.description);
  });
  const links = bloomLinks(description.root);
  expect(links.map((link) => link.label)).toEqual([
    catalogText('common.legal.terms'),
    catalogText('common.legal.privacy'),
  ]);
  for (const link of links) link.press();
  expect(mockOpenExternal.mock.calls).toEqual([
    ['https://oxy.so/transparency/legal/terms/#section-24'],
    ['https://oxy.so/transparency/legal/privacy/#section-11'],
  ]);
  act(() => description.unmount());
  act(() => promo.props.onAction());
  expect(mockSignInAccount).toHaveBeenCalledTimes(1);
  act(() => tree.unmount());
});
