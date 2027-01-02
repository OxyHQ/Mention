import TestRenderer, { act } from 'react-test-renderer';
import { useTipCheckoutStore } from '@/stores/tipCheckoutStore';
import { TipCheckoutHost } from '../TipCheckoutHost';

let mockViewer: string | undefined = 'tipper-1';
const mockSheet = jest.fn();
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ user: mockViewer ? { id: mockViewer } : null }),
}));
jest.mock('../TipPaymentSheet', () => ({
  TipPaymentSheet: (props: unknown) => {
    mockSheet(props);
    return null;
  },
}));

const active = {
  tipId: 'tip-1',
  source: { type: 'checkout_session' as const, id: 'cs_1', clientSecret: 'cs_1_secret_x' },
  amountFairBaseUnits: 100_000_000,
  viewerId: 'tipper-1',
};
let renderer: TestRenderer.ReactTestRenderer;
const render = async () => {
  await act(async () => {
    renderer = TestRenderer.create(<TipCheckoutHost />);
  });
};

beforeEach(() => {
  jest.clearAllMocks();
  mockViewer = 'tipper-1';
  useTipCheckoutStore.setState({ active: null });
});
afterEach(() => act(() => renderer.unmount()));

describe('TipCheckoutHost', () => {
  it('renders nothing until a tip is started', async () => {
    await render();
    expect(mockSheet).not.toHaveBeenCalled();
    await act(async () => useTipCheckoutStore.getState().open(active));
    expect(mockSheet).toHaveBeenCalledTimes(1);
    expect(mockSheet.mock.calls[0][0]).toMatchObject({ checkout: active });
  });

  it('never shows a checkout to an account other than the one that started it', async () => {
    useTipCheckoutStore.setState({ active: { ...active, viewerId: 'someone-else' } });
    await render();
    expect(mockSheet).not.toHaveBeenCalled();
  });

  it('closes its own checkout only', async () => {
    useTipCheckoutStore.setState({ active });
    await render();
    const { onClose } = mockSheet.mock.calls[0][0] as { onClose(): void };
    useTipCheckoutStore.getState().close('another-tip');
    expect(useTipCheckoutStore.getState().active).toEqual(active);
    await act(async () => onClose());
    expect(useTipCheckoutStore.getState().active).toBeNull();
  });
});
