import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { toElement } from '@oxy.so/bloom-language';
import { ProfileActivityStats } from '@/Sources/MentionProfile/ProfileStats.bloom';

// The person profile's activity row is ProfileStats.bloom's (ProfileScreen draws it on the web and
// on Android), not components/Profile/ProfileStats.tsx (which only the channel screen still draws):
// its reputation total is checked here against the .bloom itself, with no facade.

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

type Props = Parameters<typeof ProfileActivityStats>[0];

const ACTIVITY: Props = {
  boostsCount: 4,
  repliesCount: 5,
  onRepostsPress: jest.fn(),
  onRepliesPress: jest.fn(),
};

async function renderedText(element: React.ReactElement): Promise<string> {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(element);
  });
  const text = renderer.root
    .findAll((node) => String(node.type) === 'Text', { deep: true })
    .flatMap((node) => node.children)
    .filter((child): child is string => typeof child === 'string')
    .join(' ');
  act(() => renderer.unmount());
  return text;
}

describe('ProfileStats.bloom reputation', () => {
  it('renders a compact Oxy reputation total for people', async () => {
    const text = await renderedText(
      toElement(ProfileActivityStats({ ...ACTIVITY, reputationTotal: 1234 })),
    );

    expect(text).toContain('1.2K');
    expect(text).toMatch(/profile\.stats\.reputation|Reputation/);
  });

  it('shows nothing for zero or unknown reputation instead of a placeholder', async () => {
    for (const reputationTotal of [0, undefined]) {
      const text = await renderedText(
        toElement(ProfileActivityStats({ ...ACTIVITY, reputationTotal })),
      );

      expect(text).not.toContain('--');
      expect(text).not.toMatch(/profile\.stats\.reputation|Reputation/);
    }
  });
});
