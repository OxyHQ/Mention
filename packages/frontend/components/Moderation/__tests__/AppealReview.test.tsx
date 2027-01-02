import '@/test-support/nativeBloomMotion';
import { Text } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import { Button } from '@oxy.so/bloom/button';
import { Screen } from '@oxy.so/bloom/screen';
import { Textarea } from '@oxy.so/bloom/textarea';
import { TextFieldInput } from '@oxy.so/bloom/text-field';
import { COUNTER_NOTICE_STATEMENTS, STATEMENT_LIMITS } from '@oxy.so/contracts/client';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { authenticatedClient } from '@/utils/api';
import { openExternalLink } from '@/utils/openExternalLink';
import { EmptyState } from '@/components/common/EmptyState';
import AppealScreen from '@/app/(app)/moderation/appeal/[id]';
import { type Decision, timeline } from '../decision';

let epoch = 0;
const mockAuth = {
  oxyServices: { http: { getSessionEpoch: () => epoch } },
  user: { id: 'reader' },
  isAuthResolved: true,
  canUsePrivateApi: true,
  isPrivateApiPending: false,
};
let mockId: string | string[] = 'statement-1';
jest.mock('@/utils/api', () => ({ authenticatedClient: { get: jest.fn(), post: jest.fn() } }));
jest.mock('@/utils/openExternalLink', () => ({ openExternalLink: jest.fn() }));
jest.mock('@/lib/navigation/router', () => ({ useLocalSearchParams: () => ({ id: mockId }) }));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => mockAuth,
  OxyAuthPrompt: 'OxyAuthPrompt',
}));
jest.mock('@/components/common/EmptyState', () => ({ EmptyState: 'EmptyState' }));
jest.mock('@/components/SEO', () => ({ SEO: 'SEO' }));
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: 'PageHeader' }));
jest.mock('@oxy.so/bloom/screen', () => ({
  Screen: 'Screen',
  ScreenScrollView: 'ScreenScrollView',
}));
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: 'Loading' }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: 'en' } }),
}));
jest.mock('expo-font', () => ({ useFonts: () => [true, null], isLoaded: () => true }));

const api = jest.mocked(authenticatedClient);
const date = '2026-01-10T12:00:00.000Z';
function decision(): Decision {
  return {
    action: 'appeal',
    appeal: null,
    counterNotice: null,
    statement: {
      id: 'statement-1',
      reference: 'fixture-ref',
      restrictionType: 'content_removed',
      trigger: 'jury_verdict',
      decisionBasis: 'jury',
      detectionAutomated: true,
      decisionAutomated: false,
      ground: { kind: 'terms_violation', code: 'example', terms: 'Terms example', legal: null },
      facts: 'Private fixture',
      contentSummary: 'Example only',
      content: null,
      territorialScope: null,
      effectiveAt: date,
      expiresAt: null,
      contest: {
        kind: 'jury_appeal',
        handler: 'application',
        appealable: false,
        url: null,
        deadlineAt: null,
      },
      redress: [],
      notice: 'deliver',
      language: 'en',
      events: [],
      createdAt: date,
    },
  };
}
const filed = { status: 'open', filedAt: date, decidedAt: null, outcome: null } as const;
const sent = 'moderation.appeal.form.send';
let tree: ReactTestRenderer;
function render() {
  return (
    <BloomThemeProvider fonts={false}>
      <AppealScreen />
    </BloomThemeProvider>
  );
}
async function mount(data?: Decision) {
  if (data) api.get.mockResolvedValueOnce({ data });
  await act(async () => {
    tree = create(render());
  });
}
const buttons = (label: string) =>
  tree.root.findAllByType(Button).filter((button) => button.props.children === label);
const button = (label = sent) => buttons(label)[0].props;
const texts = () => tree.root.findAllByType(Text).map((node) => node.props.children);
const radios = () =>
  tree.root.findAll(
    (node) =>
      node.props.label === 'moderation.appeal.form.reason' && Array.isArray(node.props.options),
  );
const words = () => tree.root.findByType(Textarea).props;
function choose(text = '') {
  act(() => {
    radios()[0].props.onValueChange('context_missing');
    words().onChangeText(text);
  });
}

beforeEach(() => {
  mockAuth.user = { id: 'reader' };
  mockAuth.isAuthResolved = mockAuth.canUsePrivateApi = true;
  mockAuth.isPrivateApiPending = false;
  mockId = 'statement-1';
  signInAs('reader');
  api.get.mockReset();
  api.post.mockReset();
  jest.mocked(openExternalLink).mockClear();
});
afterEach(() => {
  act(() => tree?.unmount());
  signOutForTests();
  jest.useRealTimers();
});

it('lets the service offer an application appeal despite contest.appealable=false and sends once', async () => {
  await mount(decision());
  expect(api.get).toHaveBeenCalledWith(
    '/moderation/statements/statement-1',
    expect.objectContaining({ signal: expect.anything() }),
  );
  expect(tree.root.findByType(Screen).props.header.props.presentation).toBe('bar');
  expect(texts()).toContain('Private fixture');
  expect(button().disabled).toBe(true);
  expect(words().maxLength).toBe(STATEMENT_LIMITS.maxAppealStatement);
  expect(radios()[0].props.options).toHaveLength(6);
  choose('  review this example   ');
  api.post.mockResolvedValueOnce({ data: { appeal: filed } });
  const send = button().onPress;
  await act(async () => {
    send();
    send();
  });
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(api.post).toHaveBeenCalledWith(
    '/moderation/appeals',
    { statementId: 'statement-1', reason: 'context_missing', statement: 'review this example' },
    expect.objectContaining({ signal: expect.anything() }),
  );
  expect(buttons(sent)).toHaveLength(0);
  expect(texts()).toContain('moderation.appeal.status.open');
});

it('does not read while resolving, signed out, or using a different runtime account', async () => {
  mockAuth.isAuthResolved = false;
  await mount();
  mockAuth.isAuthResolved = true;
  mockAuth.canUsePrivateApi = false;
  await act(async () => tree.update(render()));
  expect(tree.root.findAllByProps({ label: 'moderation.appeal.signInRequired' })).toHaveLength(1);
  mockAuth.canUsePrivateApi = true;
  mockAuth.user = { id: 'someone-else' };
  await act(async () => tree.update(render()));
  expect(api.get).not.toHaveBeenCalled();
  expect(tree.root.findAllByProps({ robots: 'noindex,nofollow' })).toHaveLength(1);
});

it.each(['', '../private', '..', 'a'.repeat(65), ['one', 'two']])(
  'never reads an invalid id %p',
  async (id) => {
    mockId = id;
    await mount();
    expect(api.get).not.toHaveBeenCalled();
    expect(tree.root.findByType(EmptyState).props.title).toBe('moderation.appeal.notFound');
  },
);

it.each([401, 403, 404])(
  'does not distinguish another account from missing data on %i',
  async (status) => {
    api.get.mockRejectedValueOnce(Object.assign(new Error('private server error'), { status }));
    await mount();
    expect(tree.root.findByType(EmptyState).props.title).toBe('moderation.appeal.notFound');
    expect(texts()).not.toContain('private server error');
    expect(buttons(sent)).toHaveLength(0);
  },
);

it('retries a temporary read failure but never shows a mismatched statement', async () => {
  api.get.mockRejectedValueOnce({ status: 502 });
  await mount();
  expect(tree.root.findByType(EmptyState).props.title).toBe('moderation.appeal.loadFailed');
  const wrong = decision();
  wrong.statement.id = 'another';
  api.get.mockResolvedValueOnce({ data: wrong });
  await act(async () => tree.root.findByType(EmptyState).props.action.onPress());
  expect(texts()).not.toContain('Private fixture');
  expect(tree.root.findByType(EmptyState).props.title).toBe('moderation.appeal.notFound');
});

it.each(['2020-06-04T12:00:00Z', 'invalid'])(
  'closes an expired or invalid deadline %s, even on a stale response',
  async (deadline) => {
    const data = decision();
    data.statement.contest.deadlineAt = deadline;
    await mount(data);
    expect(buttons(sent)).toHaveLength(0);
    expect(texts()).toContain('moderation.appeal.error.closed');
  },
);

it('expires while open, including deadlines beyond the maximum native timer interval', async () => {
  jest.useFakeTimers({ now: Date.parse(date) });
  const data = decision();
  const delay = 2_147_483_647;
  data.statement.contest.deadlineAt = new Date(Date.now() + delay + 100).toISOString();
  await mount(data);
  expect(buttons(sent)).toHaveLength(1);
  act(() => jest.advanceTimersByTime(delay));
  expect(buttons(sent)).toHaveLength(1);
  act(() => jest.advanceTimersByTime(100));
  expect(buttons(sent)).toHaveLength(0);
  expect(texts()).toContain('moderation.appeal.error.closed');
});

it('rechecks expiry before sending if the timer was suspended', async () => {
  jest.useFakeTimers({ now: Date.parse(date) });
  const data = decision();
  data.statement.contest.deadlineAt = new Date(Date.now() + 1000).toISOString();
  await mount(data);
  choose();
  jest.setSystemTime(Date.now() + 1001);
  await act(async () => button().onPress());
  expect(api.post).not.toHaveBeenCalled();
  expect(buttons(sent)).toHaveLength(0);
  expect(texts()).toContain('moderation.appeal.error.closed');
});

it('cannot file where action disallows it even if the upstream contest is appealable', async () => {
  const data = decision();
  data.action = 'none';
  data.statement.contest.appealable = true;
  await mount(data);
  expect(buttons(sent)).toHaveLength(0);
  expect(texts()).toContain('Private fixture');
});

it('keeps the draft on a temporary refusal but removes the whole statement upon denial', async () => {
  await mount(decision());
  choose('example words');
  api.post
    .mockRejectedValueOnce({ status: 502, code: 'APPEAL_UNAVAILABLE' })
    .mockRejectedValueOnce({ status: 404 });
  await act(async () => button().onPress());
  expect(words().value).toBe('example words');
  expect(texts()).toContain('moderation.appeal.error.unavailable');
  await act(async () => button().onPress());
  expect(tree.root.findByType(EmptyState).props.title).toBe('moderation.appeal.notFound');
  expect(buttons(sent)).toHaveLength(0);
  expect(texts()).not.toContain('Private fixture');
});

it.each([
  [410, 'STATEMENT_APPEAL_CLOSED', 'closed'],
  [409, 'STATEMENT_APPEAL_EXISTS', 'exists'],
  [409, 'STATEMENT_NOT_APPEALABLE', 'notAppealable'],
] as const)('rechecks after %s %s and refuses stale data', async (status, code, label) => {
  await mount(decision());
  choose('   ');
  api.get.mockResolvedValueOnce({ data: decision() });
  api.post.mockRejectedValueOnce({
    isAxiosError: true,
    response: { status, data: { error: { code, message: 'server message' } } },
  });
  await act(async () => button().onPress());
  expect(api.get).toHaveBeenCalledTimes(2);
  expect(api.post.mock.calls[0][1]).toEqual({
    statementId: 'statement-1',
    reason: 'context_missing',
  });
  expect(buttons(sent)).toHaveLength(0);
  expect(texts()).toContain(`moderation.appeal.error.${label}`);
});

it('switches readers before a response returns and ignores it even if the transport does not abort', async () => {
  let deliver!: (response: { data: Decision }) => void;
  api.get.mockReturnValueOnce(
    new Promise((resolve) => {
      deliver = resolve;
    }),
  );
  await mount();
  const signal = api.get.mock.calls[0][1]?.signal;
  api.get.mockRejectedValueOnce({ status: 404 });
  mockAuth.user = { id: 'second' };
  await act(async () => {
    signInAs('second');
    tree.update(render());
  });
  expect(signal?.aborted).toBe(true);
  await act(async () => deliver({ data: decision() }));
  expect(tree.root.findByType(EmptyState).props.title).toBe('moderation.appeal.notFound');
  expect(texts()).not.toContain('Private fixture');
});

it('forgets drafts and stale callbacks even when an account switch is batched A to B to A', async () => {
  await mount(decision());
  choose('private draft');
  const stale = button().onPress;
  api.get.mockResolvedValueOnce({ data: decision() });
  await act(async () => {
    epoch++;
    signInAs('other');
    stale();
    epoch++;
    signInAs('reader');
  });
  await act(async () => stale());
  expect(api.post).not.toHaveBeenCalled();
  expect(words().value).toBe('');
  expect(button().disabled).toBe(true);
});

it('aborts a send on changing routes and ignores late success for the previous statement', async () => {
  await mount(decision());
  choose();
  let deliver!: (response: { data: { appeal: typeof filed } }) => void;
  api.post.mockReturnValueOnce(
    new Promise((resolve) => {
      deliver = resolve;
    }),
  );
  await act(async () => button().onPress());
  const data = decision();
  mockId = data.statement.id = 'statement-2';
  api.get.mockResolvedValueOnce({ data });
  await act(async () => tree.update(render()));
  expect(api.post.mock.calls[0][2]?.signal?.aborted).toBe(true);
  await act(async () => deliver({ data: { appeal: filed } }));
  expect(texts()).not.toContain('moderation.appeal.sent');
  expect(button().disabled).toBe(true);
});

it('shows an authority order and only opens the web destination supplied for redress', async () => {
  const data = decision();
  data.action = 'redress_only';
  data.statement.contest.kind = 'authority_redress';
  data.statement.redress = [
    {
      kind: 'authority',
      authority: 'Example Authority',
      memberState: 'ES',
      url: 'https://example.invalid/appeal',
      text: 'Address the authority',
    },
    {
      kind: 'court',
      authority: null,
      memberState: null,
      url: 'javascript:bad()',
      text: 'Address the court',
    },
    {
      kind: 'out_of_court',
      authority: null,
      memberState: null,
      url: 'not a URL',
      text: 'Other options',
    },
  ];
  await mount(data);
  expect(texts()).toContain('moderation.appeal.redressOnlyState');
  expect(texts()).toContain('Address the court');
  expect(buttons(sent)).toHaveLength(0);
  expect(buttons('moderation.appeal.openLink')).toHaveLength(1);
  await act(async () => button('moderation.appeal.openLink').onPress());
  expect(openExternalLink).toHaveBeenCalledWith('https://example.invalid/appeal');
  expect(api.post).not.toHaveBeenCalled();
});

it('shows the outcome once and merges local jury dates with ordered service events', async () => {
  const data = decision();
  data.appeal = {
    ...filed,
    status: 'decided',
    decidedAt: '2026-01-14T12:00:00.000Z',
    outcome: 'overturned',
  };
  data.statement.events = [
    { id: 'lift', type: 'restriction_lifted', data: {}, createdAt: '2026-01-15T12:00:00.000Z' },
    { id: 'file', type: 'contest_opened', data: {}, createdAt: date },
  ];
  expect(timeline(data).map((item) => item.kind)).toEqual([
    'restricted',
    'appealOpened',
    'overturned',
    'lifted',
  ]);
  await mount(data);
  expect(texts()).toContain('moderation.appeal.status.overturned');
  expect(buttons(sent)).toHaveLength(0);
});

const claim = 'OXY-ABCD-1234';
const fileNotice = 'moderation.appeal.counter.send';
function notice(): Decision {
  const data = decision();
  data.statement.contest.kind = 'counter_notice';
  data.action = 'counter_notice';
  data.counterNotice = { claimReference: claim, state: 'available', reinstateAt: null };
  return data;
}
const boxes = () =>
  tree.root.findAll(
    (node) =>
      typeof node.props.onCheckedChange === 'function' && typeof node.props.label === 'string',
  );
function fillInput(name: string, text: string) {
  const input = [
    ...tree.root.findAllByType(TextFieldInput),
    ...tree.root.findAllByType(Textarea),
  ].find((item) => item.props.accessibilityLabel === `moderation.appeal.counter.${name}`);
  if (!input) throw new Error(`Missing input ${name}`);
  input.props.onChangeText(text);
}

it.each([null, '', 'other'])(
  'cannot file a notice without a valid confirmed claim reference %p',
  async (value) => {
    const data = notice();
    if (data.counterNotice) data.counterNotice.claimReference = value;
    await mount(data);
    expect(buttons(fileNotice)).toHaveLength(0);
    expect(buttons(sent)).toHaveLength(0);
  },
);

it('requires the four literal affirmations, maps refused fields, then refreshes the claim without a second jury', async () => {
  const data = notice();
  await mount(data);
  expect(buttons(sent)).toHaveLength(0);
  expect(button(fileNotice).disabled).toBe(true);
  expect(boxes().map((item) => item.props.label)).toEqual(Object.values(COUNTER_NOTICE_STATEMENTS));
  const subscriber = {
    name: 'Fixture Example',
    address: 'Example street',
    phone: '+1 202 555 0100',
    email: 'fixture@example.invalid',
  };
  const material = {
    description: 'Example of an affected item',
    location: 'https://example.invalid/content',
  };
  const explanation = 'An explanation long enough to satisfy the sample.';
  act(() => {
    for (const [name, text] of Object.entries({
      ...subscriber,
      ...material,
      explanation,
      signature: subscriber.name,
    }))
      fillInput(name, ` ${text} `);
    for (const box of boxes().slice(0, 3)) box.props.onCheckedChange(true);
  });
  expect(button(fileNotice).disabled).toBe(true);
  act(() => {
    boxes()[3].props.onCheckedChange(true);
    fillInput('phone', 'bad');
  });
  expect(button(fileNotice).disabled).toBe(true);
  act(() => fillInput('phone', subscriber.phone));
  expect(button(fileNotice).disabled).toBe(false);
  api.post.mockRejectedValueOnce({
    response: { status: 400, data: { fields: { 'subscriber.phone': 'private error' } } },
  });
  await act(async () => button(fileNotice).onPress());
  expect(api.post).toHaveBeenCalledWith(
    '/moderation/counter-notices',
    {
      reference: claim,
      subscriber,
      material,
      explanation,
      signature: subscriber.name,
      statements: { perjury: true, jurisdiction: true, serviceOfProcess: true, disclosure: true },
    },
    expect.objectContaining({ signal: expect.anything() }),
  );
  expect(button(fileNotice).disabled).toBe(true);
  expect(texts()).toContain('moderation.appeal.counter.error.invalid');
  expect(texts()).not.toContain('private error');
  expect(
    tree.root.findAllByProps({ error: 'moderation.appeal.counter.error.phone' }).length,
  ).toBeGreaterThan(0);
  act(() => fillInput('phone', '+1 202 555 0101'));
  api.post.mockResolvedValueOnce({
    data: { id: 'sample-id', reference: claim, state: 'counter_noticed', fileIds: [] },
  });
  const next = notice();
  next.action = 'none';
  next.counterNotice = {
    claimReference: claim,
    state: 'filed',
    reinstateAt: '2026-02-01T12:00:00Z',
  };
  next.statement.events = [{ id: 'opened', type: 'contest_opened', createdAt: date, data: {} }];
  next.appeal = filed;
  api.get.mockResolvedValueOnce({ data: next });
  await act(async () => button(fileNotice).onPress());
  expect(api.get).toHaveBeenCalledTimes(2);
  expect(buttons(fileNotice)).toHaveLength(0);
  expect(texts()).toContain('moderation.appeal.counter.scheduled');
  expect(texts()).not.toContain('moderation.appeal.status.open');
  expect(timeline(next).map((item) => item.kind)).toEqual([
    'restricted',
    'counterNoticeFiled',
    'scheduled',
  ]);
});

it('ignores the previous account’s late write even when the new reader opens the same id', async () => {
  await mount(decision());
  expect(api.get.mock.calls[0][1]).toMatchObject({ cache: false, deduplicate: false });
  choose('fixture');
  let deliver!: (response: { data: { appeal: typeof filed } }) => void;
  api.post.mockReturnValueOnce(
    new Promise((resolve) => {
      deliver = resolve;
    }),
  );
  await act(async () => button().onPress());
  mockAuth.user = { id: 'other' };
  epoch++;
  api.get.mockRejectedValueOnce({ status: 404 });
  await act(async () => {
    signInAs('other');
    tree.update(render());
  });
  expect(api.post.mock.calls[0][2]?.signal?.aborted).toBe(true);
  await act(async () => deliver({ data: { appeal: filed } }));
  expect(texts()).not.toContain('moderation.appeal.sent');
  expect(tree.root.findByType(EmptyState).props.title).toBe('moderation.appeal.notFound');
});

it('replaces a previously visible decision if access is revoked while refreshing', async () => {
  await mount(decision());
  choose('example draft');
  api.get.mockRejectedValueOnce({ status: 403 });
  await act(async () => button('header.refresh').onPress());
  expect(texts()).not.toContain('Private fixture');
  expect(buttons(sent)).toHaveLength(0);
  expect(tree.root.findByType(EmptyState).props.title).toBe('moderation.appeal.notFound');
});

it.each([
  ['suit_filed', 'suit', 'suitFiled'],
  ['reinstated', 'reinstated', 'reinstated'],
] as const)(
  'uses the current %s notice state and does not invite a second submission',
  async (state, status, key) => {
    const data = notice();
    data.counterNotice = { state, claimReference: claim, reinstateAt: null };
    await mount(data);
    expect(texts()).toContain(`moderation.appeal.counter.state.${status}`);
    expect(texts()).toContain(`moderation.appeal.timeline.${key}`);
    expect(buttons(fileNotice)).toHaveLength(0);
  },
);
