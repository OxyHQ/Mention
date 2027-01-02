import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { GetTheAppQR, type GetTheAppQRProps } from '@oxy.so/bloom/get-the-app';
import { shareUrl } from '@oxy.so/bloom/hooks';
import { toast } from '@oxy.so/bloom/toast';
import { MentionGetTheAppQR as NativeQR } from '../MentionGetTheAppQR';
import { MentionGetTheAppQR } from '../MentionGetTheAppQR.web';

let mockOrigin: string;
jest.mock('@/config', () => ({
  get WEB_BASE_URL() {
    return mockOrigin;
  },
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@oxy.so/bloom/get-the-app', () => ({
  GetTheAppQR: 'GetTheAppQR',
  getTheAppRoom: (width: number, wide: boolean) => (wide && width >= 1024 ? 182 : 0),
}));
jest.mock('@oxy.so/bloom/hooks', () => ({ shareUrl: jest.fn() }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const listeners = new Map<string, (event: unknown) => void>();
let tree: ReactTestRenderer;
let standalone: boolean;

function render() {
  act(() => {
    tree = create(<MentionGetTheAppQR />);
  });
}

function props(): GetTheAppQRProps {
  return tree.root.findByType(GetTheAppQR).props as GetTheAppQRProps;
}

function action(id: string) {
  return props().actions?.find((item) => item.id === id);
}

function offer(overrides = {}) {
  const event = {
    isTrusted: true,
    preventDefault: jest.fn(),
    prompt: jest.fn().mockResolvedValue({ outcome: 'dismissed' }),
    ...overrides,
  };
  act(() => listeners.get('beforeinstallprompt')?.(event));
  return event;
}

beforeEach(() => {
  jest.clearAllMocks();
  standalone = false;
  mockOrigin = 'https://mention.org/';
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      innerWidth: 1280,
      matchMedia: (query: string) => ({
        matches: query === '(display-mode: standalone)' && standalone,
      }),
      addEventListener: (name: string, cb: (event: unknown) => void) => listeners.set(name, cb),
      removeEventListener: (name: string, cb: (event: unknown) => void) => {
        if (listeners.get(name) === cb) listeners.delete(name);
      },
    },
  });
});

afterEach(() => {
  act(() => tree?.unmount());
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
  if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
  else Reflect.deleteProperty(globalThis, 'navigator');
  expect(listeners.size).toBe(0);
});

it.each(['https://mention.org/', 'https://mention.earth'])(
  'links directly to the official listing on %s',
  (origin) => {
    mockOrigin = origin;
    render();
    expect(props()).toMatchObject({ wideOnly: true, link: new URL('/app', origin).href });
    expect(action('android')).toMatchObject({
      label: 'getTheApp.googlePlay',
      href: 'https://play.google.com/store/apps/details?id=org.mention.app',
      target: '_blank',
    });
    expect(action('share')?.label).toBe('postActions.copyLink');
    expect(action('install')).toBeUndefined();
    expect(shareUrl).not.toHaveBeenCalled();
  },
);

it('shares only the deployment’s own download URL on other origins', async () => {
  mockOrigin = 'https://mention.org.example.test/';
  jest.mocked(shareUrl).mockResolvedValue('copied');
  render();
  expect(props().actions?.map((item) => item.id)).toEqual(['share']);
  await action('share')?.onPress?.();
  expect(shareUrl).toHaveBeenCalledWith({
    title: 'getTheApp.title',
    url: 'https://mention.org.example.test/app',
  });
  expect(toast).toHaveBeenCalledWith('videos.link_copied', { type: 'success' });
});

it('distinguishes sharing failures from dismissals', async () => {
  Object.assign(navigator, { share: jest.fn() });
  jest.mocked(shareUrl).mockResolvedValueOnce('dismissed').mockResolvedValueOnce('failed');
  render();
  expect(action('share')?.label).toBe('videos.share');
  await action('share')?.onPress?.();
  expect(toast).not.toHaveBeenCalled();
  await action('share')?.onPress?.();
  expect(toast).toHaveBeenCalledWith('getTheApp.shareFailed', { type: 'error' });
});

it('leaves the browser in charge without a visible corner or a usable, trusted event', () => {
  render();
  expect(offer({ isTrusted: false }).preventDefault).not.toHaveBeenCalled();
  expect(offer({ prompt: undefined }).preventDefault).not.toHaveBeenCalled();
  standalone = true;
  expect(offer().preventDefault).not.toHaveBeenCalled();
  standalone = false;
  Object.assign(window, { innerWidth: 999 });
  expect(offer().preventDefault).not.toHaveBeenCalled();
  expect(action('install')).toBeUndefined();
});

it('uses a real offer once, on activation, then restores sharing even on dismissal', async () => {
  render();
  const event = offer();
  expect(event.preventDefault).toHaveBeenCalledTimes(1);
  expect(event.prompt).not.toHaveBeenCalled();
  expect(action('share')).toBeUndefined();
  const install = action('install')?.onPress;
  await act(async () => {
    install?.();
    install?.();
    expect(event.prompt).toHaveBeenCalledTimes(1);
  });
  expect(action('install')).toBeUndefined();
  expect(action('share')).toBeDefined();
  expect(toast).not.toHaveBeenCalled();
});

it('forgets stale install offers and reports a rejected prompt without claiming success', async () => {
  render();
  const old = offer();
  const press = action('install')?.onPress;
  act(() => listeners.get('appinstalled')?.({}));
  press?.();
  expect(old.prompt).not.toHaveBeenCalled();
  expect(action('install')).toBeUndefined();
  offer({ prompt: jest.fn().mockRejectedValue(new Error('blocked')) });
  await act(async () => {
    await action('install')?.onPress?.();
  });
  expect(toast).toHaveBeenCalledWith('getTheApp.installFailed', { type: 'error' });
  expect(action('share')).toBeDefined();
});

it('does not register browser events on native', () => {
  act(() => {
    tree = create(<NativeQR />);
  });
  expect(tree.toJSON()).toBeNull();
  expect(listeners.size).toBe(0);
});
