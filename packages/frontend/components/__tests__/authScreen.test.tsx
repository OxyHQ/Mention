import { act, create } from 'react-test-renderer';
import AuthScreen from '@/app/(auth)/index';
import { Link } from '@/lib/navigation/router';
import { catalogText } from '@/test-support/catalog';

const mockSignIn = jest.fn(() => Promise.resolve());
const mockOpenAccountDialog = jest.fn();

jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ signIn: mockSignIn }),
  useOxy: () => ({ openAccountDialog: mockOpenAccountDialog }),
}));
jest.mock('react-i18next', () => require('@/test-support/catalog').catalogTranslationMock());
jest.mock('@/assets/logo', () => ({ LogoIcon: () => null }));
jest.mock('@oxy.so/bloom/theme', () => ({ useTheme: () => ({ colors: { primary: 'blue' } }) }));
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
  const links = tree.root.findAllByType(Link).map((link) => ({
    label: link.props.children,
    href: link.props.href,
    target: link.props.target,
  }));
  const expected = [
    {
      label: 'Terms of Service',
      href: 'https://oxy.so/transparency/legal/terms/#section-24',
      target: '_blank',
    },
    {
      label: 'Privacy Policy',
      href: 'https://oxy.so/transparency/legal/privacy/#section-11',
      target: '_blank',
    },
  ];
  expect(links).toEqual([...expected, ...expected]);
  act(() => tree.unmount());
});
