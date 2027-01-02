import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { MentionAskProvider, useMentionAskBridge } from '@/context/MentionAskProvider';
import { insightsChartCards } from '@/components/insights/insightsChartCards';

const mockProvider = jest.fn((props: { children: React.ReactNode }) => props.children);
const mockAsk = jest.fn();
jest.mock('@gemies/sdk/ask/lean', () => {
  const React = require('react');
  return {
    GemieAskProvider: React.forwardRef(function MockGemieAskProvider(
      props: { children: React.ReactNode },
      ref: React.Ref<unknown>,
    ) {
      React.useImperativeHandle(ref, () => ({ ask: mockAsk }));
      return mockProvider(props);
    }),
  };
});
jest.mock('expo-router', () => ({ usePathname: () => '/@ada' }));
jest.mock('react-i18next', () => {
  const i18n = {
    exists: (key: string) => key === 'gemies.usageLimit.creditsTitle',
    t: (key: string, params?: { time?: string }) => `mention:${key}:${params?.time ?? ''}`,
  };
  return {
    useTranslation: () => ({
      t: (key: string, options?: { path?: string }) =>
        options?.path ? `${key} ${options.path}` : key,
      i18n,
    }),
  };
});

describe('MentionAskProvider', () => {
  it('mounts the SDK’s one sheet, telling Gemies the app and the screen the person is on', async () => {
    await act(async () => {
      TestRenderer.create(<MentionAskProvider>{null}</MentionAskProvider>);
    });
    const props = mockProvider.mock.calls.at(-1)?.[0] as unknown as Record<string, unknown>;
    expect(props.app).toBe('mention');
    expect(props.preload).toBe(false);
    expect(props.clientContext).toBe('gemies.mention.clientContext gemies.mention.onScreen /@ada');
    // The sheet draws its charts with the insights chunk's cards, so they load once.
    expect(props.chartCards).toBe(insightsChartCards);
    expect(props.welcomeSuggestions).toBeUndefined();
    expect(props.welcomeCards).toEqual([
      {
        id: 'proposal-0',
        icon: '💡',
        title: 'header.gemies.suggestions.idea.text',
        body: 'header.gemies.suggestions.idea.draft',
        actionLabel: 'header.gemies.useSuggestion',
        prompt: 'header.gemies.suggestions.idea.draft',
      },
      {
        id: 'proposal-1',
        icon: '🧭',
        title: 'header.gemies.suggestions.start.text',
        body: 'header.gemies.suggestions.start.draft',
        actionLabel: 'header.gemies.useSuggestion',
        prompt: 'header.gemies.suggestions.start.draft',
      },
    ]);
  });

  it('gives the sheet its words in the person’s language, and leaves missing keys to the SDK', async () => {
    await act(async () => {
      TestRenderer.create(<MentionAskProvider>{null}</MentionAskProvider>);
    });
    const props = mockProvider.mock.calls.at(-1)?.[0] as unknown as {
      labels: { sendFailed: string; t: (key: string, params?: Record<string, unknown>) => string };
    };
    // A refused send and the usage limit are Mention's catalogue's, in every locale it ships.
    expect(props.labels.sendFailed).toBe('gemies.sendFailed');
    expect(props.labels.t('usageLimit.creditsTitle')).toBe(
      'mention:gemies.usageLimit.creditsTitle:',
    );
    expect(props.labels.t('chat.bloom.scrollToLatest')).toBe('chat.bloom.scrollToLatest');
  });
});

it('opens the app’s existing Gemies sheet from support, safely before mount and after unmount', () => {
  let bridge!: ReturnType<typeof useMentionAskBridge>;
  function Harness({ ready }: { ready: boolean }) {
    bridge = useMentionAskBridge();
    return ready ? <MentionAskProvider askRef={bridge.askRef}>{null}</MentionAskProvider> : null;
  }
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<Harness ready={false} />);
  });
  const openSupport = bridge.openGemies;
  act(() => {
    openSupport();
  });
  expect(mockAsk).not.toHaveBeenCalled();
  act(() => {
    renderer.update(<Harness ready />);
  });
  expect(bridge.openGemies).toBe(openSupport);
  act(() => {
    openSupport();
  });
  expect(mockAsk).toHaveBeenCalledTimes(1);
  act(() => {
    renderer.update(<Harness ready={false} />);
  });
  act(() => {
    openSupport();
  });
  expect(mockAsk).toHaveBeenCalledTimes(1);
  act(() => {
    renderer.unmount();
  });
});
