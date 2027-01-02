import TestRenderer, { act } from 'react-test-renderer';
import { ProfileTipButton } from '../ProfileTipButton';

let mockSignedIn = true;
let mockEnabled: boolean | undefined = true;
const mockSignIn = jest.fn().mockResolvedValue(undefined);
const mockOpenTipSheet = jest.fn();
const mockEligibility = jest.fn();
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/icons/RiHandCoinLine', () => ({ RiHandCoinLine: () => null }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { name?: string }) => `${key}:${values?.name ?? ''}`,
  }),
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: mockSignedIn ? { id: 'viewer-1' } : undefined,
    canUsePrivateApi: mockSignedIn,
    signIn: mockSignIn,
  }),
}));
jest.mock('@/hooks/useTipEligibility', () => ({
  useTipEligibility: (...args: unknown[]) => {
    mockEligibility(...args);
    return { data: mockEnabled };
  },
}));
jest.mock('../openTipSheet', () => ({
  openTipSheet: (...args: unknown[]) => mockOpenTipSheet(...args),
}));

let renderer: TestRenderer.ReactTestRenderer;
function render(props: Partial<React.ComponentProps<typeof ProfileTipButton>> = {}) {
  act(() => {
    renderer = TestRenderer.create(
      <ProfileTipButton accountId="creator-1" handle="ada" displayName="Ada" {...props} />,
    );
  });
  return renderer.root.findAll((node) => (node.type as unknown) === 'Button');
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSignedIn = true;
  mockEnabled = true;
});
afterEach(() => act(() => renderer.unmount()));

describe('ProfileTipButton', () => {
  it('is the Tip action of a creator who receives tips, and opens the sheet for them', () => {
    const [button] = render();
    expect(button.props.accessibilityLabel).toBe('tips.action.tipProfile:Ada');
    act(() => button.props.onPress());
    expect(mockOpenTipSheet).toHaveBeenCalledWith({ creatorId: 'creator-1', creatorName: 'Ada' });
  });

  it('names the creator by handle when they have no display name', () => {
    const [button] = render({ displayName: undefined });
    act(() => button.props.onPress());
    expect(mockOpenTipSheet).toHaveBeenCalledWith({ creatorId: 'creator-1', creatorName: '@ada' });
  });

  it('is absent for a creator who does not receive tips or whose answer is not in yet', () => {
    mockEnabled = false;
    expect(render()).toHaveLength(0);
    act(() => renderer.unmount());
    mockEnabled = undefined;
    expect(render()).toHaveLength(0);
  });

  it('is absent on your own profile, and asks nothing about it', () => {
    expect(render({ accountId: 'viewer-1' })).toHaveLength(0);
    expect(mockEligibility).toHaveBeenLastCalledWith('viewer-1', false);
  });

  it('is absent, and asks nothing, for an account that cannot be tipped here', () => {
    expect(render({ eligible: false })).toHaveLength(0);
    expect(mockEligibility).toHaveBeenLastCalledWith('creator-1', false);
  });

  it('asks a signed-out visitor to sign in instead of opening the sheet', () => {
    mockSignedIn = false;
    const [button] = render();
    act(() => button.props.onPress());
    expect(mockSignIn).toHaveBeenCalledTimes(1);
    expect(mockOpenTipSheet).not.toHaveBeenCalled();
  });
});
