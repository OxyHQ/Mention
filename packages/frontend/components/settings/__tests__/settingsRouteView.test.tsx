import TestRenderer, { act } from 'react-test-renderer';
import { toElement } from '@oxy.so/bloom-language';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import { SettingsRoute } from '../SettingsRoute.bloom';

const mockOpen = jest.fn();
const mockRouter = { canGoBack: jest.fn(() => true), back: jest.fn(), replace: jest.fn() };
jest.mock('@/context/MentionSettingsContext', () => ({
  useMentionSettings: () => ({ open: mockOpen }),
}));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => mockRouter }));

let renderer: TestRenderer.ReactTestRenderer | undefined;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  jest.clearAllMocks();
  mockRouter.canGoBack.mockReturnValue(true);
});

function draw(page: string) {
  return (
    <BloomThemeProvider fonts={false}>{toElement(SettingsRoute({ page }))}</BloomThemeProvider>
  );
}

describe('SettingsRoute (the .bloom view a settings route draws)', () => {
  it('opens the settings modal on its page and goes back', () => {
    act(() => {
      renderer = TestRenderer.create(draw('privacy/hide-counts'));
    });
    expect(mockOpen).toHaveBeenCalledTimes(1);
    expect(mockOpen).toHaveBeenCalledWith('privacy/hide-counts');
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it('opens the modal on its root for the account page', () => {
    act(() => {
      renderer = TestRenderer.create(draw('account'));
    });
    expect(mockOpen).toHaveBeenCalledTimes(1);
    expect(mockOpen.mock.calls[0][0]).toBeUndefined();
  });

  it('goes home when there is nothing to go back to', () => {
    mockRouter.canGoBack.mockReturnValue(false);
    act(() => {
      renderer = TestRenderer.create(draw('feed'));
    });
    expect(mockRouter.back).not.toHaveBeenCalled();
    expect(mockRouter.replace).toHaveBeenCalledWith('/');
  });

  it('opens once: a re-render with the same page does not open again', () => {
    act(() => {
      renderer = TestRenderer.create(draw('feed'));
    });
    act(() => {
      renderer?.update(draw('feed'));
    });
    expect(mockOpen).toHaveBeenCalledTimes(1);
  });
});
