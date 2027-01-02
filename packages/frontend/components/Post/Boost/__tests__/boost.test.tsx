import '@/test-support/nativeBloomMotion';
import type { ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { TextFieldInput } from '@oxy.so/bloom/text-field';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import { PeableSheetCheckout, sessionSource } from '@peable.to/sdk/checkout/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as peableCheckoutUi from '@/components/payments/peableCheckoutUi';
import { BoostWithdrawalSettings } from '@/components/settings/BoostWithdrawalSettings';
import { authenticatedClient } from '@/utils/api';
import { presentCancelableSheet, presentSheet } from '@/utils/sheet';
import { confirmDialog } from '@/utils/alerts';
import { toast } from '@oxy.so/bloom/toast';
import { catalogText, catalogTranslationMock } from '@/test-support/catalog';
import { Link } from '@/lib/navigation/router';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import mockSpanish from '@/locales/es.json';
import PostActions from '../../PostActions';
import { BoostAction } from '../BoostAction';
import BoostSheet from '../BoostSheet';
import { PostBoostInfo } from '../PostBoostInfo';
import type { BoostDetails, PromotionAmount } from '@/types/boost';

let mockLanguage: 'en' | 'es' = 'en';
jest.mock('react-i18next', () => {
  const catalog =
    jest.requireActual<typeof import('@/test-support/catalog')>('@/test-support/catalog');
  const t = (key: string, values?: Record<string, unknown>) => {
    const spanish: Record<string, string> = {
      'promotion.declaration': mockSpanish.promotion.declaration,
      'promotion.immediateStart': mockSpanish.promotion.immediateStart,
      'promotion.termsLink': mockSpanish.promotion.termsLink,
    };
    const own = mockLanguage === 'es' ? spanish[key] : undefined;
    return own
      ? own.replace('{{terms}}', String(values?.terms ?? ''))
      : catalog.catalogText(key, values);
  };
  return { useTranslation: () => ({ t, i18n: { language: mockLanguage } }) };
});
jest.mock('expo-crypto', () => ({
  randomUUID: jest.requireActual<typeof import('node:crypto')>('node:crypto').randomUUID,
}));
jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: jest.fn(), post: jest.fn() },
  isNotFoundError: (error: { status?: number }) => error.status === 404,
}));
jest.mock('@/utils/sheet', () => ({ presentCancelableSheet: jest.fn(), presentSheet: jest.fn() }));
jest.mock('@/utils/alerts', () => ({ confirmDialog: jest.fn() }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: { error: jest.fn() } }));
const mockSignIn = jest.fn(async () => undefined);
let mockSignedIn = true;
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: mockSignedIn ? { id: 'viewer' } : null,
    canUsePrivateApi: mockSignedIn,
    signIn: mockSignIn,
  }),
  useOxy: () => ({ activeSessionId: 'session' }),
}));
jest.mock('@peable.to/sdk/checkout/ui', () => ({
  PeableSheetCheckout: () => null,
  sessionSource: jest.fn(),
}));
jest.mock('react-native-gesture-handler', () => ({
  ...jest.requireActual('react-native-gesture-handler'),
  GestureDetector: ({ children }: { children: ReactNode }) => children,
}));

const get = jest.mocked(authenticatedClient.get);
const post = jest.mocked(authenticatedClient.post);
const present = jest.mocked(presentCancelableSheet);
const endpoint = '/posts/post-1/boost';
const review = { termsVersion: 'boost-terms-1', maxAmountMinorUnits: 50_000 };
const initial: BoostDetails = {
  eligible: true,
  ineligibleReasons: [],
  minimum: { currency: 'EUR', amount: 5 },
  // Part of it is spent: the button shows what the post received.
  remaining: { currency: 'EUR', amount: 7.25 },
  received: { currency: 'EUR', amount: 12.5 },
  boosters: [
    { oxyUserId: 'payer-1', handle: 'ana', displayName: 'Ana', contributedAt: '2026-12-02' },
  ],
  boostersNextCursor: 'next',
};

function Actions({ balance }: { balance?: PromotionAmount }) {
  return (
    <BloomThemeProvider fonts={false}>
      <PostActions
        t={catalogTranslationMock().useTranslation().t as never}
        promotionAction={<BoostAction postId="post-1" authorId="author" balance={balance} />}
        engagement={{ likes: 0, replies: 0 }}
        onLike={() => true}
        onRepost={() => {}}
        onSave={() => {}}
        onShare={() => {}}
      />
    </BloomThemeProvider>
  );
}

let renderer: ReactTestRenderer;
let boostQueryClient: QueryClient;
const actions = () =>
  renderer.root.findAll(
    (action) =>
      typeof action.props.count === 'number' &&
      action.props.accessibilityLabel?.startsWith('Boost, €'),
  );

beforeEach(() => {
  mockLanguage = 'en';
  mockSignedIn = true;
  jest.mocked(presentSheet).mockReset();
  jest.mocked(toast.error).mockClear();
  mockSignIn.mockClear();
  boostQueryClient = new QueryClient();
  get.mockReset().mockImplementation(async (url) => {
    if (url === `${endpoint}/checkout`) return { data: review };
    throw new Error(`Unexpected GET ${url}`);
  });
  post.mockReset();
  present.mockReset().mockResolvedValue(undefined);
  jest.mocked(confirmDialog).mockReset();
  jest.mocked(sessionSource).mockReset();
});

afterEach(async () => {
  if (renderer) await act(async () => renderer.unmount());
});

it('offers Boost on a post that arrives without a balance, and says so when it cannot be boosted', async () => {
  get.mockRejectedValueOnce({ status: 404 });
  await act(async () => {
    renderer = create(<Actions />);
  });
  expect(actions()[0].props.count).toBe(0);
  expect(get).not.toHaveBeenCalled();
  await act(async () => actions()[0].props.onPress());
  expect(toast.error).toHaveBeenCalledWith(catalogText('promotion.ineligible.unavailable'));
  expect(actions()[0].props.count).toBe(0);
  expect(present).not.toHaveBeenCalled();
});

it('shows a signed-out reader the button and asks them to sign in', async () => {
  mockSignedIn = false;
  await act(async () => {
    renderer = create(<Actions />);
  });
  await act(async () => actions()[0].props.onPress());
  expect(mockSignIn).toHaveBeenCalledTimes(1);
  expect(get).not.toHaveBeenCalled();
});

it('opens one sheet using a fresh read and shows the latest localized balance', async () => {
  get.mockResolvedValueOnce({ data: initial });
  await act(async () => {
    renderer = create(<Actions balance={{ currency: 'EUR', amount: 2 }} />);
  });
  await act(async () => actions()[0].props.onPress());
  expect(get).toHaveBeenCalledWith(endpoint, {
    params: { currency: 'EUR' },
    signal: expect.anything(),
  });
  expect(present).toHaveBeenCalledTimes(1);
  // The dialog's own bar: it draws the close button and the system's back closes it.
  const options = present.mock.calls[0][1];
  expect(options.header).toEqual({ title: catalogText('promotion.title'), largeTitle: false });
  expect(options.dismissOnBackdrop).toBeUndefined();
  expect(options.dismissOnBack).toBeUndefined();
  expect(actions()[0].props.accessibilityLabel).toBe(
    catalogText('promotion.received', { amount: '€12.50' }),
  );
});

it('writes the amount beside the rocket once there is one, and nothing at zero', async () => {
  const written = () =>
    renderer.root
      .findAll((node) => typeof node.type === 'string' && typeof node.props.children === 'string')
      .map((node) => node.props.children);
  await act(async () => {
    renderer = create(<Actions balance={{ currency: 'EUR', amount: 12.5 }} />);
  });
  expect(written()).toContain('€12.50');
  await act(async () => {
    renderer.update(<Actions balance={{ currency: 'EUR', amount: 0 }} />);
  });
  expect(written().filter((text) => text.includes('€'))).toEqual([]);
});

async function renderSheet(details = initial, ownPost = false) {
  await act(async () => {
    renderer = create(
      <QueryClientProvider client={boostQueryClient}>
        <BloomThemeProvider fonts={false}>
          <BoostSheet
            endpoint={endpoint}
            postId="post-1"
            initial={details}
            ownPost={ownPost}
            signal={new AbortController().signal}
            onBalance={jest.fn()}
            onUnavailable={jest.fn()}
            onClose={jest.fn()}
          />
        </BloomThemeProvider>
      </QueryClientProvider>,
    );
  });
}

function button(key: string) {
  return renderer.root
    .findAll((element) => element.props.children === catalogText(key))
    .find((element) => typeof element.props.onPress === 'function');
}

function hasCopy(key: string) {
  return renderer.root.findAll((element) => element.props.children === catalogText(key)).length > 0;
}

async function enterAmount(value: string) {
  await act(async () => renderer.root.findAllByType(TextFieldInput)[0].props.onChangeText(value));
}

const immediateStartCopy = () =>
  catalogText('promotion.immediateStart', { terms: catalogText('promotion.termsLink') });

function checkbox(key: string) {
  const text = key === 'promotion.immediateStart' ? immediateStartCopy() : catalogText(key);
  const found = renderer.root
    .findAll((element) => (element.props.label ?? element.props.accessibilityLabel) === text)
    .find((element) => typeof element.props.onCheckedChange === 'function');
  if (!found) throw new Error(`Missing checkbox ${key}`);
  return found;
}

async function check(key: string) {
  await act(async () => checkbox(key).props.onCheckedChange(true));
}

it('shows payer identities in server order with cursor pagination and no duplicates', async () => {
  await renderSheet();
  get.mockResolvedValueOnce({
    data: {
      ...initial,
      boostersNextCursor: undefined,
      boosters: [
        ...initial.boosters,
        { oxyUserId: 'payer-2', handle: 'bruno', contributedAt: '2026-11-30' },
      ],
    },
  });
  const payerNames = () =>
    renderer.root
      .findAll((row) => row.props.title === 'Ana' || row.props.title === '@bruno')
      .map((row) => row.props.title)
      .filter((name, i, names) => i === 0 || name !== names[i - 1]);
  expect(payerNames()).toEqual(['Ana']);
  await act(async () => button('promotion.moreBoosters')?.props.onPress());
  expect(get).toHaveBeenCalledWith(endpoint, {
    params: { currency: 'EUR', cursor: 'next' },
    signal: expect.anything(),
  });
  expect(payerNames()).toEqual(['Ana', '@bruno']);
  expect(button('promotion.moreBoosters')).toBeUndefined();
});

it.each([
  [
    'en',
    'Terms',
    'I accept the Terms and want the boost to start now; I understand that, once it has been applied, I lose the right to withdraw.',
  ],
  [
    'es',
    'Términos',
    'Acepto los Términos y quiero que el impulso empiece ya; sé que, una vez aplicado, pierdo el derecho a desistir.',
  ],
] as const)(
  'renders the approved %s consent copy with an inline Terms link to A6 Boost',
  async (language, word, copy) => {
    mockLanguage = language;
    await renderSheet();
    const consent = renderer.root.findByProps({ accessibilityLabel: copy });
    const [termsLink, ...others] = renderer.root.findAllByType(Link);
    const [beforeTerms, , afterTerms] = termsLink.parent?.props.children ?? [];

    expect(others).toHaveLength(0);
    expect(consent.props.checked).toBe(false);
    expect(consent.props.onCheckedChange).toEqual(expect.any(Function));
    expect(consent.findAllByType(Link)).toHaveLength(0);
    expect(termsLink.props.children).toBe(word);
    expect(`${beforeTerms}${word}${afterTerms}`).toBe(copy);
    expect(termsLink.props.href).toBe(
      'https://oxy.so/transparency/legal/terms/#section-24-heading-6',
    );
    expect(termsLink.props.target).toBe('_blank');
    expect(termsLink.props.rel).toBe('noopener noreferrer');
    expect(
      termsLink.findAllByProps({ href: termsLink.props.href }).map((node) => ({
        role: node.props.role ?? node.props.accessibilityRole,
        interactive: typeof (node.props.onClick ?? node.props.onPress) === 'function',
      })),
    ).toContainEqual({ role: 'link', interactive: true });
    const boxes = renderer.root.findAll(
      (node) => typeof node.props.onCheckedChange === 'function' && node.props.checked === false,
    );
    expect(new Set(boxes.map((box) => box.props.onCheckedChange)).size).toBe(2);
    const political = boxes.find((box) => box.props.label);
    if (!political) throw new Error('Missing political checkbox');
    expect(political.props.checked).toBe(false);
    expect(political.props.label).toBe(
      language === 'es' ? mockSpanish.promotion.declaration : catalogText('promotion.declaration'),
    );
    expect(political.props.accessibilityLabel).not.toBe(copy);
  },
);

it('requires a valid amount and both unchecked declarations before initiating checkout', async () => {
  post.mockRejectedValueOnce({ status: 503, code: 'payment_unavailable' });
  await renderSheet();
  const submit = () => {
    const found = button('promotion.continue');
    if (!found) throw new Error('Missing payment button');
    return found;
  };
  expect(hasCopy('promotion.recipient')).toBe(true);
  expect(hasCopy('promotion.commercialNotice')).toBe(true);
  expect(checkbox('promotion.declaration').props.checked).toBe(false);
  expect(checkbox('promotion.immediateStart').props.checked).toBe(false);
  await enterAmount('5,50');
  expect(
    renderer.root.findAll(
      (element) =>
        element.props.children === catalogText('promotion.totalWithTax', { amount: '€5.50' }),
    ),
  ).not.toHaveLength(0);
  expect(submit().props.disabled).toBe(true);
  await act(async () => submit().props.onPress());
  expect(post).not.toHaveBeenCalled();
  await check('promotion.declaration');
  expect(submit().props.disabled).toBe(true);
  await enterAmount('4,99');
  await check('promotion.immediateStart');
  expect(submit().props.disabled).toBe(true);
  await enterAmount('5,001');
  await check('promotion.immediateStart');
  expect(submit().props.disabled).toBe(true);
  await enterAmount('500,01');
  await check('promotion.immediateStart');
  expect(submit().props.disabled).toBe(true);
  await enterAmount('5,50');
  expect(checkbox('promotion.immediateStart').props.checked).toBe(false);
  await check('promotion.immediateStart');
  expect(submit().props.disabled).toBe(false);
  await act(async () => submit().props.onPress());
  expect(post).toHaveBeenCalledWith(
    `${endpoint}/contributions`,
    {
      amount: 5.5,
      currency: 'EUR',
      political: false,
      immediateStartAcknowledged: true,
      termsVersion: review.termsVersion,
      requestId: expect.any(String),
    },
    { signal: expect.anything() },
  );
  expect(hasCopy('promotion.checkoutUnavailable')).toBe(true);
  expect(renderer.root.findAllByType(PeableSheetCheckout)).toHaveLength(0);
});

it('keeps the payer list accessible while billing review is unavailable', async () => {
  get.mockRejectedValueOnce({ status: 503, code: 'payment_unavailable' });
  await renderSheet();
  expect(hasCopy('Ana')).toBe(true);
  expect(hasCopy('promotion.checkoutUnavailable')).toBe(true);
  expect(button('promotion.continue')).toBeUndefined();
  expect(post).not.toHaveBeenCalled();
});

it('does not create a contribution when the checkout UI cannot load', async () => {
  const load = jest
    .spyOn(peableCheckoutUi, 'loadPeableCheckoutUi')
    .mockRejectedValueOnce(new Error('Checkout chunk unavailable'));
  try {
    await renderSheet();
    await enterAmount('5');
    await check('promotion.declaration');
    await check('promotion.immediateStart');
    await act(async () => button('promotion.continue')?.props.onPress());
    expect(post).not.toHaveBeenCalled();
    expect(hasCopy('promotion.checkoutFailed')).toBe(true);
  } finally {
    load.mockRestore();
  }
});

it('reuses the order request ID when its response was lost', async () => {
  post.mockRejectedValueOnce({ status: 503 });
  post.mockResolvedValueOnce({ data: { contribution: { id: 'contribution', status: 'paid' } } });
  await renderSheet(initial, true);
  get.mockResolvedValueOnce({ data: initial });
  await enterAmount('8.75');
  await check('promotion.declaration');
  await check('promotion.immediateStart');
  await act(async () => button('promotion.continue')?.props.onPress());
  await act(async () => button('promotion.continue')?.props.onPress());
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[0]?.[1]).toMatchObject({ requestId: expect.any(String) });
  expect(post.mock.calls[0]?.[1]).toEqual(post.mock.calls[1]?.[1]);
});

it('uses the exact Peable-paid remainder in the embedded payment sheet', async () => {
  const source = { type: 'checkout_session', id: 'cs_test', clientSecret: 'test-secret' } as const;
  jest.mocked(sessionSource).mockReturnValueOnce(source);
  post.mockResolvedValueOnce({
    data: {
      contribution: { id: 'contribution', status: 'pending_payment' },
      checkout: {
        clientSecret: 'test-secret',
        checkoutAmountMinorUnits: 375,
        currency: 'EUR',
        livemode: false,
      },
    },
  });
  await renderSheet(initial, true);
  get.mockResolvedValueOnce({ data: initial });
  expect(hasCopy('promotion.recipient')).toBe(true);
  await enterAmount('8.75');
  await check('promotion.declaration');
  await check('promotion.immediateStart');
  await act(async () => button('promotion.continue')?.props.onPress());
  const checkout = renderer.root.findByType(PeableSheetCheckout);
  expect(checkout.props.source).toEqual(source);
  expect(sessionSource).toHaveBeenCalledWith('test-secret');
  expect(checkout.props.expected).toEqual({ amount: '375', currency: 'EUR', livemode: false });
  expect(checkout.props.presentation).toEqual({ merchant: 'Oxy Platforms, Inc.' });
  await act(async () => checkout.props.onSettled('complete'));
  expect(hasCopy('promotion.paymentSubmitted')).toBe(true);
  expect(get).not.toHaveBeenCalledWith(endpoint, expect.anything());
  await act(async () => {
    boostQueryClient.setQueryData(viewerQueryKeys.boostCheckout('viewer', 'post-1'), {
      postId: 'post-1',
      contributionId: 'contribution',
      status: 'paid',
    });
  });
  expect(get).toHaveBeenCalledWith(endpoint, expect.anything());
});

it('refreshes a fully credit-funded Boost without opening Peable', async () => {
  post.mockResolvedValueOnce({ data: { contribution: { id: 'contribution', status: 'paid' } } });
  await renderSheet(initial, true);
  get.mockResolvedValueOnce({ data: initial });
  await enterAmount('8.75');
  await check('promotion.declaration');
  await check('promotion.immediateStart');
  await act(async () => button('promotion.continue')?.props.onPress());
  expect(renderer.root.findAllByType(PeableSheetCheckout)).toHaveLength(0);
  expect(hasCopy('promotion.paymentSubmitted')).toBe(true);
  expect(get).toHaveBeenCalledWith(endpoint, expect.anything());
});

it('presents the localized statement of reasons returned by the purchase endpoint', async () => {
  post.mockRejectedValueOnce({
    status: 422,
    details: { reasons: ['political-content'], decisionId: 'ref-1' },
  });
  await renderSheet();
  get.mockResolvedValueOnce({ data: initial });
  await enterAmount('6');
  await check('promotion.declaration');
  await check('promotion.immediateStart');
  await act(async () => button('promotion.continue')?.props.onPress());
  expect(hasCopy('promotion.ineligible.political')).toBe(true);
  expect(
    renderer.root.findAll(
      (element) =>
        element.props.children ===
        catalogText('promotion.decisionReference', { reference: 'ref-1' }),
    ),
  ).not.toHaveLength(0);
  expect(button('promotion.continue')).toBeUndefined();
});

it('requires a fresh acknowledgement if billing returns a new terms version', async () => {
  await renderSheet();
  await enterAmount('6');
  await check('promotion.declaration');
  await check('promotion.immediateStart');
  post.mockRejectedValueOnce({ status: 409, code: 'CHECKOUT_REVIEW_CHANGED' });
  get.mockResolvedValueOnce({ data: { ...review, termsVersion: 'boost-terms-2' } });
  await act(async () => button('promotion.continue')?.props.onPress());
  expect(hasCopy('promotion.reviewChanged')).toBe(true);
  expect(checkbox('promotion.immediateStart').props.checked).toBe(false);
  expect(button('promotion.continue')?.props.disabled).toBe(true);
  await check('promotion.immediateStart');
  post.mockRejectedValueOnce({ status: 503 });
  await act(async () => button('promotion.continue')?.props.onPress());
  expect(post).toHaveBeenLastCalledWith(
    `${endpoint}/contributions`,
    expect.objectContaining({ termsVersion: 'boost-terms-2' }),
    expect.anything(),
  );
});

it('offers author removal even at zero when the server says a paused Boost can be removed', async () => {
  await renderSheet(
    { ...initial, canRemove: true, remaining: { currency: 'EUR', amount: 0 } },
    true,
  );
  jest.mocked(confirmDialog).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await act(async () => button('promotion.remove')?.props.onPress());
  expect(post).not.toHaveBeenCalled();
  await act(async () => button('promotion.remove')?.props.onPress());
  expect(post).toHaveBeenCalledWith(`${endpoint}/remove`, undefined, { signal: expect.anything() });
  expect(button('promotion.remove')).toBeUndefined();
  expect(hasCopy('promotion.removed')).toBe(true);
});

it('uses the confirmed withdrawal endpoint only for a contribution returned for this buyer', async () => {
  await renderSheet({
    ...initial,
    canRemove: true,
    withdrawableContributions: [
      { id: 'my-contribution', amount: 6, currency: 'EUR', contributedAt: '2026-12-01T10:00:00Z' },
    ],
  });
  expect(button('promotion.remove')).toBeUndefined();
  jest.mocked(confirmDialog).mockResolvedValueOnce(true);
  get.mockResolvedValueOnce({ data: initial });
  await act(async () => button('promotion.withdraw')?.props.onPress());
  expect(confirmDialog).toHaveBeenCalledWith(
    expect.objectContaining({ okText: catalogText('promotion.confirmWithdrawal') }),
  );
  expect(post).toHaveBeenCalledWith(
    '/posts/boost/contributions/my-contribution/withdrawal',
    undefined,
    { signal: expect.anything() },
  );
  expect(button('promotion.withdraw')).toBeUndefined();
  expect(hasCopy('promotion.withdrawn')).toBe(true);
});

it('lists the localized political and protected-age reasons without offering payment', async () => {
  await renderSheet({
    ...initial,
    eligible: false,
    ineligibleReasons: ['political-content', 'buyer-protected', 'not-public', 'new-server-reason'],
  });
  expect(hasCopy('promotion.ineligible.political')).toBe(true);
  expect(hasCopy('promotion.ineligible.protected')).toBe(true);
  expect(hasCopy('promotion.ineligible.public')).toBe(true);
  expect(hasCopy('promotion.ineligible.unavailable')).toBe(true);
  expect(button('promotion.continue')).toBeUndefined();
  expect(hasCopy('Ana')).toBe(true);
});

const withdrawalEndpoint = '/posts/boost/contributions/withdrawable';

async function renderWithdrawalSettings() {
  const client = new QueryClient();
  await act(async () => {
    renderer = create(
      <QueryClientProvider client={client}>
        <BloomThemeProvider fonts={false}>
          <BoostWithdrawalSettings />
        </BloomThemeProvider>
      </QueryClientProvider>,
    );
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

it('hides the Account withdrawal section for an account that cannot read it', async () => {
  get.mockRejectedValueOnce({ status: 404 });
  await renderWithdrawalSettings();
  expect(get).toHaveBeenCalledWith(withdrawalEndpoint, expect.anything());
  expect(hasCopy('promotion.withdrawalsTitle')).toBe(false);
  expect(button('promotion.withdraw')).toBeUndefined();
});

it('lets the payer withdraw from Account settings without opening the post', async () => {
  get.mockResolvedValueOnce({
    data: {
      withdrawableContributions: [
        { id: 'deleted-post-purchase', currency: 'EUR', amount: 5, contributedAt: '2026-12-01' },
      ],
    },
  });
  await renderWithdrawalSettings();
  expect(hasCopy('promotion.withdrawalsTitle')).toBe(true);
  jest.mocked(confirmDialog).mockResolvedValueOnce(true);
  await act(async () => button('promotion.withdraw')?.props.onPress());
  expect(post).toHaveBeenCalledWith(
    '/posts/boost/contributions/deleted-post-purchase/withdrawal',
    undefined,
    { signal: expect.anything() },
  );
  expect(hasCopy('promotion.withdrawn')).toBe(true);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(button('promotion.withdraw')).toBeUndefined();
});

const promotion = {
  adId: 'ad-1',
  payer: { oxyUserId: 'payer-1', handle: 'ana', displayName: 'Ana' },
  isDonation: true,
};
const boosted = () => (
  <BloomThemeProvider fonts={false}>
    <BoostAction
      postId="post-1"
      authorId="author"
      balance={{ currency: 'EUR', amount: 12.5 }}
      promotion={promotion}
    />
  </BloomThemeProvider>
);

it('shows a signed-out reader the money behind a boosted post, and its info', async () => {
  mockSignedIn = false;
  await act(async () => {
    renderer = create(boosted());
  });
  expect(actions()[0].props.count).toBe(12.5);
  expect(actions()[0].props.accessibilityLabel).toBe(
    catalogText('promotion.received', { amount: '€12.50' }),
  );
  await act(async () => actions()[0].props.onPress());
  expect(presentSheet).toHaveBeenCalledTimes(1);
  expect(mockSignIn).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
});

it('keeps the amount on a boosted post that takes no further top-ups', async () => {
  get.mockRejectedValueOnce({ status: 404 });
  await act(async () => {
    renderer = create(boosted());
  });
  await act(async () => actions()[0].props.onPress());
  expect(actions()[0].props.count).toBe(12.5);
  expect(presentSheet).toHaveBeenCalledTimes(1);
});

it('offers a signed-out reader the sign-in from Post info', async () => {
  mockSignedIn = false;
  const onClose = jest.fn();
  await act(async () => {
    renderer = create(
      <BloomThemeProvider fonts={false}>
        <PostBoostInfo promotion={promotion} onClose={onClose} />
      </BloomThemeProvider>,
    );
  });
  await act(async () => button('auth.banner.signIn')?.props.onPress());
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(mockSignIn).toHaveBeenCalledTimes(1);
});

it('says in Post info that the post has a Boost, who paid and why it is shown', async () => {
  await act(async () => {
    renderer = create(
      <BloomThemeProvider fonts={false}>
        <PostBoostInfo promotion={promotion} onClose={jest.fn()} />
      </BloomThemeProvider>,
    );
  });
  expect(
    renderer.root.findAll(
      (element) =>
        element.props.children === catalogText('promotion.paidBy', { payer: 'Ana (@ana)' }),
    ).length,
  ).toBeGreaterThan(0);
  for (const key of [
    'promotion.boosted',
    'promotion.donation',
    'promotion.whyRanking',
    'promotion.whyTargeting',
    'promotion.whyOptOut',
  ]) {
    expect(hasCopy(key)).toBe(true);
  }
  expect(renderer.root.findAllByType(Link).map((link) => link.props.href)).toEqual([
    expect.stringMatching(/\/transparency\/boosts$/),
    'https://oxy.so/transparency/legal/terms/#section-24-heading-6',
  ]);
  expect(mockSpanish.promotion.boosted).toContain('Boost');
});
