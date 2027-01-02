import { Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { catalogText } from '@/test-support/catalog';
import { useTipCheckoutStore } from '@/stores/tipCheckoutStore';
import { TipSheet } from '../TipSheet';

/**
 * The amount step of a tip: presets and a typed FAIR amount, the plain risk note, and Continue. It speaks FAIR
 * only and never a value in another currency, and it hands the open checkout to the host.
 */

const mockStart = jest.fn();
const mockToast = jest.fn();
let mockUuid = 0;
jest.mock('@/services/tipService', () => ({
  tipService: { start: (...args: unknown[]) => mockStart(...args) },
}));
const mockSource = jest.fn((secret: string) =>
  secret.startsWith('cs_')
    ? { type: 'checkout_session', id: secret.split('_secret_')[0], clientSecret: secret }
    : null,
);
jest.mock('@/components/payments/peableCheckoutUi', () => ({
  loadPeableCheckoutUi: async () => ({ sessionSource: (secret: string) => mockSource(secret) }),
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => `key-${++mockUuid}` }));
jest.mock('react-i18next', () => require('@/test-support/catalog').catalogTranslationMock());
jest.mock('@oxy.so/bloom/toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/text-field', () => ({ TextFieldInput: 'TextFieldInput' }));
jest.mock('@oxy.so/bloom/admonition', () => {
  const { Text: NativeText } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Admonition: ({ children }: { children: string }) => <NativeText>{children}</NativeText>,
  };
});
jest.mock('@oxy.so/bloom/typography', () => ({
  Text: jest.requireActual<typeof import('react-native')>('react-native').Text,
}));
jest.mock('@oxy.so/core/logger', () => ({
  createLogger: () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() }),
}));
jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => ({ user: { id: 'tipper-1' } }) }));

let renderer: TestRenderer.ReactTestRenderer;
const onClose = jest.fn();

function render(props: Partial<React.ComponentProps<typeof TipSheet>> = {}) {
  act(() => {
    renderer = TestRenderer.create(
      <TipSheet creatorId="creator-1" creatorName="Ada" onClose={onClose} {...props} />,
    );
  });
}
const texts = () =>
  renderer.root.findAllByType(Text).map((node) => [node.props.children].flat().join(''));
const buttons = () => renderer.root.findAll((node) => (node.type as unknown) === 'Button');
const buttonNamed = (label: string) => {
  const found = buttons().find((node) => [node.props.children].flat().join('') === label);
  if (!found) throw new Error(`no button "${label}" in ${buttons().map((b) => b.props.children)}`);
  return found;
};
const field = () => renderer.root.findByType('TextFieldInput' as never);
const type = (value: string) => act(() => field().props.onValueChange(value));
const press = async (label: string) =>
  act(async () => {
    await buttonNamed(label).props.onPress();
  });

beforeEach(() => {
  jest.clearAllMocks();
  mockUuid = 0;
  useTipCheckoutStore.setState({ active: null });
});
afterEach(() => act(() => renderer.unmount()));

describe('TipSheet', () => {
  it('names the creator, says the FAIR goes straight to their own wallet, and states the risk plainly', () => {
    render();
    const shown = texts();
    expect(shown).toContain(catalogText('tips.sheet.title', { name: 'Ada' }));
    expect(shown).toContain(catalogText('tips.sheet.direct', { name: 'Ada' }));
    expect(shown).toContain(catalogText('tips.sheet.risk'));
    expect(catalogText('tips.sheet.risk')).toMatch(/can't be undone/i);
  });

  it('never talks about price, value or investment, or shows another currency', () => {
    render();
    const everything = [...texts(), ...buttons().map((b) => [b.props.children].flat().join(''))]
      .join(' ')
      .toLowerCase();
    expect(everything).not.toMatch(/price|invest|worth|profit|return|gain|\$|€|£|usd|eur/);
  });

  it('offers the presets, starting on 5 FAIR, and continues with the chosen preset', async () => {
    mockStart.mockResolvedValue({
      tip: { id: 'tip-1', status: 'pending' },
      clientSecret: 'cs_1_secret_x',
    });
    render({ postId: 'post-9' });
    for (const preset of [1, 5, 10, 25]) {
      expect(buttonNamed(`${preset} FAIR`)).toBeDefined();
    }
    expect(buttonNamed('5 FAIR').props.pressed).toBe(true);
    act(() => buttonNamed('10 FAIR').props.onPress());
    expect(buttonNamed('10 FAIR').props.pressed).toBe(true);
    await press('Tip 10 FAIR');

    expect(mockStart).toHaveBeenCalledWith({
      creatorId: 'creator-1',
      amountFairBaseUnits: 1_000_000_000,
      idempotencyKey: 'key-1',
      postId: 'post-9',
    });
    expect(useTipCheckoutStore.getState().active).toEqual({
      tipId: 'tip-1',
      source: { type: 'checkout_session', id: 'cs_1', clientSecret: 'cs_1_secret_x' },
      amountFairBaseUnits: 1_000_000_000,
      viewerId: 'tipper-1',
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('sends a typed amount in base units, and leaves postId out for a profile tip', async () => {
    mockStart.mockResolvedValue({
      tip: { id: 'tip-2', status: 'pending' },
      clientSecret: 'cs_2_secret_x',
    });
    render();
    type('2,5');
    await press('Tip 2.5 FAIR');
    expect(mockStart).toHaveBeenCalledWith({
      creatorId: 'creator-1',
      amountFairBaseUnits: 250_000_000,
      idempotencyKey: 'key-1',
    });
  });

  it('refuses an amount that is not a tip, says why, and sends nothing', async () => {
    render();
    for (const [typed, key] of [
      ['abc', 'tips.sheet.amountFormat'],
      ['0.001', 'tips.sheet.amountTooSmall'],
      ['10001', 'tips.sheet.amountTooLarge'],
      ['1.123456789', 'tips.sheet.amountPrecision'],
    ] as const) {
      type(typed);
      expect(texts()).toContain(catalogText(key));
      expect(buttonNamed(catalogText('tips.sheet.continue')).props.disabled).toBe(true);
    }
    await press('Continue');
    expect(mockStart).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('retries the same amount with the same key, and a new amount is a new attempt', async () => {
    mockStart.mockRejectedValueOnce(new Error('offline'));
    mockStart.mockResolvedValue({
      tip: { id: 'tip-3', status: 'pending' },
      clientSecret: 'cs_3_secret_x',
    });
    render();
    await press('Tip 5 FAIR');
    expect(mockToast).toHaveBeenCalledWith(catalogText('tips.errors.generic'), { type: 'error' });
    expect(onClose).not.toHaveBeenCalled();
    await press('Tip 5 FAIR');
    expect(
      mockStart.mock.calls.map(([body]) => (body as { idempotencyKey: string }).idempotencyKey),
    ).toEqual(['key-1', 'key-1']);
    act(() => renderer.unmount());
    render();
    type('7');
    await press('Tip 7 FAIR');
    expect((mockStart.mock.calls[2][0] as { idempotencyKey: string }).idempotencyKey).toBe('key-2');
  });

  it('says why the server refused, in the tip vocabulary', async () => {
    mockStart.mockRejectedValue({
      isAxiosError: true,
      response: { status: 409, data: { code: 'creator-not-receiving' } },
    });
    render();
    await press('Tip 5 FAIR');
    expect(mockToast).toHaveBeenCalledWith(catalogText('tips.errors.notReceiving'), {
      type: 'error',
    });
    expect(useTipCheckoutStore.getState().active).toBeNull();
  });

  it('opens no checkout when the secret is not a session’s', async () => {
    mockStart.mockResolvedValue({
      tip: { id: 'tip-5', status: 'pending' },
      clientSecret: 'pi_nope',
    });
    render();
    await press('Tip 5 FAIR');
    expect(mockToast).toHaveBeenCalledWith(catalogText('tips.checkout.unavailable'), {
      type: 'error',
    });
    expect(useTipCheckoutStore.getState().active).toBeNull();
  });

  it('opens no checkout for a tip that can no longer be paid', async () => {
    mockStart.mockResolvedValue({ tip: { id: 'tip-4', status: 'expired' }, clientSecret: null });
    render();
    await press('Tip 5 FAIR');
    expect(mockToast).toHaveBeenCalledWith(catalogText('tips.checkout.closed'), { type: 'error' });
    expect(useTipCheckoutStore.getState().active).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
