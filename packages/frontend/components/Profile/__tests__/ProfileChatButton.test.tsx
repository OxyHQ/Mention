import TestRenderer, { act } from 'react-test-renderer';
import type { ProfileData } from '@/hooks/useProfileData';
import { ProfileChatButton } from '../ProfileChatButton';

const mockSignIn = jest.fn().mockResolvedValue(undefined);
const mockOpen = jest.fn();
let mockSignedIn = true;
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    canUsePrivateApi: mockSignedIn,
    signIn: mockSignIn,
    user: mockSignedIn ? { id: 'self' } : undefined,
  }),
}));
jest.mock('@/hooks/useOpenInAllo', () => ({ useOpenInAllo: () => mockOpen }));

let renderer: TestRenderer.ReactTestRenderer;
function render(fields: Partial<ProfileData>) {
  const profile = { id: 'abc-1', username: 'ada', ...fields } as ProfileData;
  act(() => {
    renderer = TestRenderer.create(<ProfileChatButton profile={profile} handle="ada" />);
  });
  return renderer.root.findAllByProps({ accessibilityLabel: 'profile.actions.messageInAllo' });
}
afterEach(() => {
  act(() => renderer.unmount());
  mockSignedIn = true;
  jest.clearAllMocks();
});

it.each([
  { id: 'self' },
  { id: '../x' },
  { isFederated: true },
  { isAgent: true },
  { isAutomated: true },
  { isBlocked: true },
  { kind: 'channel' },
] as Partial<ProfileData>[])('hides unavailable account %j', (fields) => {
  expect(render(fields)).toHaveLength(0);
});

it('addresses a person by Oxy ID rather than a mutable username', () => {
  const [button] = render({});
  act(() => button.props.onPress());
  expect(mockOpen).toHaveBeenCalledWith(
    { app: 'allo://c/abc-1', web: 'https://allo.you/c/abc-1' },
    'profile.allo.notInstalled',
  );
});

it('opens account entry for a signed-out visitor', () => {
  mockSignedIn = false;
  const [button] = render({});
  act(() => button.props.onPress());
  expect(mockSignIn).toHaveBeenCalledTimes(1);
  expect(mockOpen).not.toHaveBeenCalled();
});
