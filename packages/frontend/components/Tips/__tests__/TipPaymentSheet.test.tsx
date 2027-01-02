import TestRenderer, { act } from 'react-test-renderer';
import { catalogText } from '@/test-support/catalog';
import type { ActiveTipCheckout } from '@/stores/tipCheckoutStore';
import { TipPaymentSheet } from '../TipPaymentSheet';

/**
 * A tip's Peable checkout. The sheet reports what the gateway says; only Mention's own server says the tip
 * settled, and only that shows success.
 */

const mockGet = jest.fn();
const mockToast = jest.fn();
let mockSheetProps: Record<string, any> | null = null;
let mockViewer: string | undefined = 'tipper-1';
jest.mock('@/services/tipService', () => ({
  tipService: { get: (...args: unknown[]) => mockGet(...args) },
}));
jest.mock('react-i18next', () => {
  const { catalogText: text } = require('@/test-support/catalog');
  return { useTranslation: () => ({ t: text, i18n: { language: 'de' } }) };
});
jest.mock('@oxy.so/bloom/toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));
jest.mock('@oxy.so/core/logger', () => ({
  createLogger: () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() }),
}));
jest.mock('expo-web-browser', () => ({
  openBrowserAsync: jest.fn(async () => undefined),
  dismissBrowser: jest.fn(),
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ user: mockViewer ? { id: mockViewer } : null }),
}));
jest.mock('@peable.to/sdk/checkout/ui', () => ({
  sessionSource: (secret: string) =>
    secret.startsWith('cs_')
      ? { type: 'checkout_session', id: secret.split('_secret_')[0], clientSecret: secret }
      : null,
  PeableSheetCheckout: (props: Record<string, unknown>) => {
    mockSheetProps = props;
    return null;
  },
}));

const checkout: ActiveTipCheckout = {
  tipId: 'tip-1',
  clientSecret: 'cs_test1_secret_abc',
  amountFairBaseUnits: 500_000_000,
  viewerId: 'tipper-1',
};
const onClose = jest.fn();
let renderer: TestRenderer.ReactTestRenderer;
const render = (value: ActiveTipCheckout = checkout) =>
  act(() => {
    renderer = TestRenderer.create(<TipPaymentSheet checkout={value} onClose={onClose} />);
  });
const tick = () =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(0);
  });

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockSheetProps = null;
  mockViewer = 'tipper-1';
});
afterEach(() => {
  act(() => renderer.unmount());
  jest.useRealTimers();
});

describe('TipPaymentSheet', () => {
  it('pays the tip’s checkout in FAIR, expecting exactly the amount the tipper reviewed', () => {
    render();
    expect(mockSheetProps?.source).toEqual({
      type: 'checkout_session',
      id: 'cs_test1',
      clientSecret: 'cs_test1_secret_abc',
    });
    expect(mockSheetProps?.expected).toEqual({ amount: '500000000', currency: 'FAIR' });
    expect(mockSheetProps?.locale).toBe('de');
  });

  it('renders nothing for a checkout that is another account’s, or that is not a session', () => {
    mockViewer = 'someone-else';
    render();
    expect(mockSheetProps).toBeNull();
    act(() => renderer.unmount());
    mockViewer = 'tipper-1';
    render({ ...checkout, clientSecret: 'pi_nope' });
    expect(mockSheetProps).toBeNull();
  });

  it('shows success only once the server says the tip settled, polling until then', async () => {
    mockGet
      .mockResolvedValueOnce({ id: 'tip-1', status: 'pending' })
      .mockResolvedValueOnce({ id: 'tip-1', status: 'settled' });
    render();
    await act(async () => mockSheetProps?.onSettled('complete'));
    expect(mockSheetProps?.outcome).toBeNull();
    await tick();
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mockSheetProps?.outcome).toBeNull();
    expect(mockToast).not.toHaveBeenCalled();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(3_000);
    });
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(mockSheetProps?.outcome).toBe('succeeded');
    expect(mockToast).toHaveBeenCalledWith(catalogText('tips.checkout.sent'), { type: 'success' });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(30_000);
    });
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('never shows success because the sheet was closed or the gateway settled', async () => {
    mockGet.mockResolvedValue({ id: 'tip-1', status: 'pending' });
    render();
    await act(async () => mockSheetProps?.onSettled('complete'));
    await tick();
    expect(mockSheetProps?.outcome).toBeNull();
    act(() => mockSheetProps?.onClose());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockToast).not.toHaveBeenCalled();
  });

  it.each(['failed', 'expired'])('reports a %s tip as not sent', async (status) => {
    mockGet.mockResolvedValue({ id: 'tip-1', status });
    render();
    await act(async () => mockSheetProps?.onSettled('expired'));
    await tick();
    expect(mockSheetProps?.outcome).toBe('failed');
    expect(mockToast).toHaveBeenCalledWith(catalogText('tips.checkout.failed'), { type: 'error' });
  });

  it('keeps asking after a read fails', async () => {
    mockGet
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ id: 'tip-1', status: 'settled' });
    render();
    await act(async () => mockSheetProps?.onSettled('complete'));
    await tick();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(3_000);
    });
    expect(mockSheetProps?.outcome).toBe('succeeded');
  });

  it('closes with an error when the order cannot be paid here', () => {
    render();
    act(() => mockSheetProps?.onUnavailable('mismatch'));
    expect(mockToast).toHaveBeenCalledWith(catalogText('tips.checkout.unavailable'), {
      type: 'error',
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
