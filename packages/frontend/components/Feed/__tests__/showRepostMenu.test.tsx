import { showActionMenu } from '@/components/common/ActionMenu.bloom';
import { buildMenuGroups } from '@/components/common/actionMenuGroups';
import { showRepostMenu } from '../showRepostMenu.bloom';

jest.mock('@/components/common/ActionMenu.bloom', () => ({ showActionMenu: jest.fn() }));
// The menu localizes through the app's i18n when it opens; here it echoes each label's fallback.
jest.mock('@/lib/i18n', () => ({
  __esModule: true,
  default: { t: (_key: string, fallback: string) => fallback },
}));

it.each([false, true])(
  'offers repost and quote without publishing on open (boosted=%s)',
  (isReposted) => {
    const onRepost = jest.fn();
    const onQuote = jest.fn();
    showRepostMenu({ isBoosted: isReposted, quotesDisabled: false, onRepost, onQuote });
    const request = jest.mocked(showActionMenu).mock.calls.at(-1)![0];
    expect(request.groups[0].map((action) => action.label)).toEqual([
      isReposted ? 'Undo repost' : 'Repost',
      'Quote',
    ]);
    expect(onRepost).not.toHaveBeenCalled();
    expect(onQuote).not.toHaveBeenCalled();
    const close = jest.fn();
    // The language's request types its groups read-only; the TS helper takes its own copy.
    const actions = buildMenuGroups(
      request.groups.map((group) => [...group]),
      close,
    )[0];
    actions[1].onPress();
    expect(onQuote).toHaveBeenCalledTimes(1);
    expect(onRepost).not.toHaveBeenCalled();
    expect(close.mock.invocationCallOrder[0]).toBeLessThan(onQuote.mock.invocationCallOrder[0]);
    actions[0].onPress();
    expect(onRepost).toHaveBeenCalledTimes(1);
  },
);

it('respects the author disabling quotes', () => {
  showRepostMenu({
    isBoosted: false,
    quotesDisabled: true,
    onRepost: jest.fn(),
    onQuote: jest.fn(),
  });
  expect(
    jest
      .mocked(showActionMenu)
      .mock.calls.at(-1)![0]
      .groups[0].map((action) => action.label),
  ).toEqual(['Repost']);
});
