import TestRenderer, { act } from 'react-test-renderer';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { openExternalLink } from '@/utils/openExternalLink';
import en from '@/locales/en.json';
import { SignInBanner } from '../SignInBanner';

const mockSignInAccount = jest.fn();

jest.mock('@oxy.so/bloom/bottom-promo', () => ({ BottomPromo: 'BottomPromo' }));
jest.mock('@oxy.so/bloom/theme', () => ({
  useTheme: () => ({ colors: { textSecondary: '#666' } }),
}));
jest.mock('@oxy.so/bloom/typography', () => ({ Text: 'Text' }));
jest.mock('@/utils/openExternalLink', () => ({ openExternalLink: jest.fn() }));
jest.mock('@/components/auth/useAccountEntry', () => ({
  useAccountEntry: () => ({ signInAccount: mockSignInAccount }),
}));

it('uses the shared invitation and links both policies in the language’s own order', async () => {
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
  i18n.addResource('en', 'translation', 'auth.signup.legalNotice', '{{privacy}} and {{terms}}');
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <I18nextProvider i18n={i18n}>
        <SignInBanner />
      </I18nextProvider>,
    );
  });
  const banner = tree.root.findByProps({ testID: 'sign-in-banner' });
  expect(banner.props).toMatchObject({
    title: en.auth.banner.title,
    description: en.auth.banner.subtitle,
    actionLabel: en.auth.banner.continueWithOxy,
    actionMaxWidth: 400,
  });
  act(() => banner.props.onAction());
  expect(mockSignInAccount).toHaveBeenCalledTimes(1);
  const notice = banner.props.supportingContent;
  act(() => tree.update(<I18nextProvider i18n={i18n}>{notice}</I18nextProvider>));
  const links = tree.root.findAll(
    (node) => typeof node.type === 'string' && node.props.accessibilityRole === 'link',
  );
  expect(links.map((node) => node.props.children)).toEqual([
    en.common.legal.privacy,
    en.common.legal.terms,
  ]);
  act(() => links.forEach((link) => link.props.onPress()));
  expect(openExternalLink).toHaveBeenNthCalledWith(
    1,
    'https://oxy.so/transparency/legal/privacy/#section-11',
  );
  expect(openExternalLink).toHaveBeenNthCalledWith(
    2,
    'https://oxy.so/transparency/legal/terms/#section-24',
  );
  act(() => tree.unmount());
});
