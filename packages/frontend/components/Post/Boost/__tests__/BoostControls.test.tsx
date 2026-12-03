import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { toElement } from '@oxy.so/bloom-language/core';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import { authenticatedClient } from '@/utils/api';
import { confirmDialog } from '@/utils/alerts';
import { BoostControls } from '../BoostControls.bloom';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en-US' } }),
}));
jest.mock('@/utils/api', () => ({ authenticatedClient: { post: jest.fn() } }));
jest.mock('@/utils/alerts', () => ({ confirmDialog: jest.fn() }));

const post = jest.mocked(authenticatedClient.post);
const contribution = {
  id: 'c/1',
  amount: 6,
  currency: 'EUR',
  contributedAt: '2026-12-01T10:00:00Z',
};
let renderer: ReactTestRenderer;

function hasCopy(text: string) {
  return renderer.root.findAll((element) => element.props.children === text).length > 0;
}

async function render(props: Partial<Parameters<typeof BoostControls>[0]> = {}) {
  const onWithdraw = jest.fn();
  const controller = new AbortController();
  await act(async () => {
    renderer = create(
      <BloomThemeProvider fonts={false}>
        {toElement(
          BoostControls({
            withdrawals: [contribution],
            getSignal: () => controller.signal,
            onWithdraw,
            ...props,
          }),
        )}
      </BloomThemeProvider>,
    );
  });
  return { onWithdraw, controller };
}

function withdrawButton() {
  return renderer.root
    .findAll((element) => element.props.children === 'promotion.withdraw')
    .find((element) => typeof element.props.onPress === 'function');
}

beforeEach(() => {
  jest.clearAllMocks();
});

it('writes each contribution as its amount and its medium date', async () => {
  await render();
  expect(hasCopy('€6.00 · Dec 1, 2026')).toBe(true);
});

it('draws nothing without a removal, a withdrawal, more to load or a result', async () => {
  await render({ withdrawals: [] });
  // Only the theme provider's own view is left.
  expect(renderer.toJSON()).toMatchObject({ children: null });
});

it('encodes the contribution id and says when payments are unavailable', async () => {
  const { onWithdraw } = await render({ title: 'promotion.withdrawalsTitle' });
  expect(hasCopy('promotion.withdrawalsTitle')).toBe(true);
  jest.mocked(confirmDialog).mockResolvedValueOnce(true);
  post.mockRejectedValueOnce({ status: 503 });
  await act(async () => withdrawButton()?.props.onPress());
  expect(post).toHaveBeenCalledWith('/posts/boost/contributions/c%2F1/withdrawal', undefined, {
    signal: expect.anything(),
  });
  expect(onWithdraw).not.toHaveBeenCalled();
  expect(hasCopy('promotion.withdrawUnavailable')).toBe(true);
});

it('does nothing once the surface has closed', async () => {
  const { controller } = await render();
  controller.abort();
  await act(async () => withdrawButton()?.props.onPress());
  expect(confirmDialog).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});
