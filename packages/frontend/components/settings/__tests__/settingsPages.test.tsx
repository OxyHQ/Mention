import { isValidElement } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { SETTINGS_PAGE_IDS } from '../settingsRoutes';
import { useMentionSettingsPages, type MentionSettingsPages } from '../settingsPages.bloom';

/**
 * The settings dialog is told its pages and its navigation by this one hook. A page that has a route
 * but no entry opens an empty dialog, and a row that names no page does nothing, so the three lists
 * (the routes, the pages, the rows) must agree.
 */
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string } | string) =>
      typeof options === 'string' ? options : (options?.defaultValue ?? key),
  }),
}));

jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({}),
  useOxy: () => ({}),
  OxySignInButton: () => null,
}));

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.mock('expo-audio', () => ({ createAudioPlayer: jest.fn(), setAudioModeAsync: jest.fn() }));

function pages(): MentionSettingsPages {
  let value!: MentionSettingsPages;
  function Probe() {
    value = useMentionSettingsPages();
    return null;
  }
  act(() => {
    TestRenderer.create(<Probe />);
  });
  return value;
}

describe('useMentionSettingsPages', () => {
  it('has exactly one page for each settings route', () => {
    expect(Object.keys(pages().pages).sort()).toEqual([...SETTINGS_PAGE_IDS].sort());
  });

  it('gives every page a title and content a React element can draw', () => {
    for (const [id, page] of Object.entries(pages().pages)) {
      expect(typeof page.title).toBe('string');
      expect(page.title.length).toBeGreaterThan(0);
      expect(isValidElement(page.content)).toBe(true);
      expect(id).toBeTruthy();
    }
  });

  it('lists only pages that exist, once, under the heading of the page', () => {
    const { pages: all, groups } = pages();
    const listed = groups.flatMap((group) => group.items);
    for (const item of listed) {
      expect(item.page && item.page in all).toBe(true);
      expect(item.label).toBe(all[item.page as string]?.title);
      expect(item.icon).toBeDefined();
    }
    const targets = listed.map((item) => item.page);
    expect(new Set(targets).size).toBe(targets.length);
  });

  it('names the two groups of the dialog, in order', () => {
    expect(pages().groups.map((group) => group.key)).toEqual(['personal', 'preferences']);
  });
});
