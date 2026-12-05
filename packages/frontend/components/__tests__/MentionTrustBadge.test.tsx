import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import TestRenderer, { act } from 'react-test-renderer';
import type { ReactNode } from 'react';
import { Text as MockText } from 'react-native';
import { toElement } from '@oxy.so/bloom-language/core';
import { MentionTrustBadge } from '@/components/MentionTrustBadge.bloom';
import en from '@/locales/en.json';
import es from '@/locales/es.json';

let mockGoldLabel = en.profile.reputationCheck.plusLabel;
const mockRead = jest.fn();
jest.mock('@/hooks/useReputationCheck', () => ({ useReputationCheck: () => mockRead() }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => (key === 'profile.reputationCheck.plusLabel' ? mockGoldLabel : key),
  }),
}));
jest.mock('@oxy.so/bloom/trust-badge', () => ({
  TrustBadge: ({ score }: { score: number }) =>
    score ? <MockText testID="standard-check">{score}</MockText> : null,
}));
jest.mock('@oxy.so/bloom/tooltip', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: ReactNode }) => children,
  TooltipContent: ({ children }: { children: ReactNode }) => <MockText>{children}</MockText>,
}));

let rendered: TestRenderer.ReactTestRenderer;
function badgeFor(score: number) {
  act(() => {
    rendered = TestRenderer.create(
      <BloomThemeProvider fonts={false}>
        {toElement(MentionTrustBadge({ accountId: 'account', score }))}
      </BloomThemeProvider>,
    );
  });
  return rendered.root;
}

beforeEach(() => {
  mockRead.mockReset();
});
afterEach(() => {
  act(() => rendered?.unmount());
});

it.each([
  [en, 'Verified by reputation · Plus subscriber'],
  [es, 'Verificado por reputación · suscriptor Plus'],
] as const)('uses the exact gold tooltip and accessible tap text', (locale, expected) => {
  mockGoldLabel = locale.profile.reputationCheck.plusLabel;
  mockRead.mockReturnValue({ data: { enabled: true, gold: true } });
  const badge = badgeFor(100);
  expect(badge.findAllByProps({ accessibilityLabel: expected }).length).toBeGreaterThan(0);
  expect(badge.findAllByProps({ children: expected }).length).toBeGreaterThan(0);
});

it('keeps the standard reputation badge when the wearer opted out', () => {
  mockRead.mockReturnValue({ data: { enabled: true, gold: false } });
  const badge = badgeFor(100);
  expect(badge.findAllByProps({ testID: 'standard-check' }).length).toBeGreaterThan(0);
  expect(badge.findAllByProps({ accessibilityRole: 'button' })).toHaveLength(0);
});

it('does not render a check or look up Plus at a reputation score of zero', () => {
  const badge = badgeFor(0);
  expect(mockRead).not.toHaveBeenCalled();
  expect(badge.findAllByProps({ testID: 'standard-check' })).toHaveLength(0);
  expect(badge.findAllByProps({ accessibilityRole: 'button' })).toHaveLength(0);
});
