import type { ReactNode } from 'react';
import { Text as MockText } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

import { AccountTrustBadge } from '../AccountBadge';
import { catalogText } from '@/test-support/catalog';

/**
 * At a reputation score of 100 an account that is a Plus subscriber (and has not opted out) wears the
 * gold check instead of the trust seal. Everywhere else the seal is drawn and Plus is never looked up:
 * a lookup per feed row would be a request per row.
 */

const mockRead = jest.fn();
jest.mock('@/hooks/useReputationCheck', () => ({ useReputationCheck: () => mockRead() }));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => ({
    isDark: false,
    colors: { text: '#000', textSecondary: '#666', primary: '#7c3aed' },
  }),
}));
jest.mock('react-i18next', () =>
  jest.requireActual('@/test-support/catalog').catalogTranslationMock(),
);
jest.mock('@oxy.so/bloom/tooltip', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: ReactNode }) => children,
  TooltipContent: ({ children }: { children: ReactNode }) => <MockText>{children}</MockText>,
}));

const GOLD_LABEL = catalogText('profile.reputationCheck.plusLabel');

let rendered: ReactTestRenderer | undefined;
function badge(props: { score: number; accountId?: string }) {
  act(() => {
    rendered = TestRenderer.create(<AccountTrustBadge size={18} {...props} />);
  });
  return (rendered as ReactTestRenderer).root;
}

beforeEach(() => {
  mockRead.mockReset();
});
afterEach(() => {
  act(() => rendered?.unmount());
  rendered = undefined;
});

it('draws the gold check for a Plus account at 100', () => {
  mockRead.mockReturnValue({ data: { enabled: true, gold: true } });
  const root = badge({ score: 100, accountId: 'account' });
  expect(root.findAllByProps({ accessibilityLabel: GOLD_LABEL }).length).toBeGreaterThan(0);
});

it('keeps the seal when the account is not Plus or opted out', () => {
  mockRead.mockReturnValue({ data: { enabled: true, gold: false } });
  const root = badge({ score: 100, accountId: 'account' });
  expect(mockRead).toHaveBeenCalled();
  expect(root.findAllByProps({ accessibilityLabel: GOLD_LABEL })).toHaveLength(0);
});

it('keeps the seal when the lookup fails', () => {
  mockRead.mockReturnValue({ data: { enabled: true, gold: true }, isError: true });
  const root = badge({ score: 100, accountId: 'account' });
  expect(root.findAllByProps({ accessibilityLabel: GOLD_LABEL })).toHaveLength(0);
});

it('never looks Plus up below 100 or without an account', () => {
  badge({ score: 99, accountId: 'account' });
  act(() => rendered?.unmount());
  badge({ score: 100 });
  expect(mockRead).not.toHaveBeenCalled();
});
