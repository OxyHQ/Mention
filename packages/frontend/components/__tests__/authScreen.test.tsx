import { act, create } from 'react-test-renderer';
import AuthScreen from '@/app/(auth)/index';
import { bloomLinks } from '@/test-support/bloomLinks';
import { catalogText } from '@/test-support/catalog';

const mockSignIn = jest.fn(() => Promise.resolve());
const mockOpenAccountDialog = jest.fn();

const mockOpenExternal = jest.fn();
jest.mock('@oxy.so/bloom/hooks', () => ({
  ...jest.requireActual('@oxy.so/bloom/hooks'),
  openExternal: (href: string) => mockOpenExternal(href),
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ signIn: mockSignIn }),
  useOxy: () => ({ openAccountDialog: mockOpenAccountDialog }),
}));
jest.mock('react-i18next', () => require('@/test-support/catalog').catalogTranslationMock());
jest.mock('@/assets/logo', () => ({ LogoIcon: () => null }));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => ({ colors: { primary: 'blue' } }),
}));
jest.mock('@oxy.so/bloom/button', () => ({
  Button: ({ children, onPress }: { children: string; onPress: () => void }) => {
    const { Pressable, Text } = require('react-native');
    return (
      <Pressable testID={children} onPress={onPress}>
        <Text>{children}</Text>
      </Pressable>
    );
  },
}));

it('offers a new reader account creation and a returning one sign-in', () => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(<AuthScreen />);
  });
  const press = (id: string) =>
    act(() => {
      tree.root.findAll((node) => node.props.testID === id)[0].props.onPress();
    });

  press(catalogText('auth.signIn.createAccount'));
  expect(mockOpenAccountDialog).toHaveBeenCalledWith('signup');
  expect(mockSignIn).not.toHaveBeenCalled();

  press(catalogText('auth.signIn.withOxy'));
  expect(mockSignIn).toHaveBeenCalledTimes(1);
  act(() => tree.unmount());
});

it('shows both Mention legal links on each layout before the signup dialog opens', () => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(<AuthScreen />);
  });
  // Both layouts draw the notice; each link opens its page outside the app (an anchor with
  // target _blank on the web).
  const links = bloomLinks(tree.root);
  expect(links.map((link) => link.label)).toEqual([
    'Terms of Service',
    'Privacy Policy',
    'Terms of Service',
    'Privacy Policy',
  ]);
  for (const link of links) link.press();
  const terms = ['https://oxy.so/transparency/legal/terms/#section-24'];
  const privacy = ['https://oxy.so/transparency/legal/privacy/#section-11'];
  expect(mockOpenExternal.mock.calls).toEqual([terms, privacy, terms, privacy]);
  act(() => tree.unmount());
});
