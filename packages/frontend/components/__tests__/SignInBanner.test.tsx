import TestRenderer, { act } from 'react-test-renderer';
import { SignInBanner } from '../SignInBanner';

const mockSignInAccount = jest.fn();

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@oxy.so/bloom/bottom-promo', () => ({ BottomPromo: 'BottomPromo' }));
jest.mock('@/components/auth/SignupLegalNotice', () => ({
  SignupLegalNotice: 'SignupLegalNotice',
}));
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
  expect(promo.props.title).toBe('auth.banner.title');
  expect(promo.props.actionLabel).toBe('auth.banner.continueWithOxy');
  let description!: TestRenderer.ReactTestRenderer;
  act(() => {
    description = TestRenderer.create(promo.props.description);
  });
  expect(description.root.findAllByType('SignupLegalNotice' as never)).toHaveLength(1);
  act(() => description.unmount());
  act(() => promo.props.onAction());
  expect(mockSignInAccount).toHaveBeenCalledTimes(1);
  act(() => tree.unmount());
});
