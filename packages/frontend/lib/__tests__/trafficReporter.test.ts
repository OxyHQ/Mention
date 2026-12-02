/**
 * Anonymous traffic reports (#2371) leave the device only with analytics
 * consent (#2078), which is off until the person turns it on.
 */

const mockPost = jest.fn(async () => ({ data: undefined }));
const mockStorage = new Map<string, unknown>();

jest.mock('@/utils/api', () => ({
  authenticatedClient: { post: (...args: unknown[]) => mockPost(...(args as [])) },
}));
jest.mock('@/utils/storage', () => ({
  Storage: {
    get: async (key: string) => mockStorage.get(key) ?? null,
    set: async (key: string, value: unknown) => {
      mockStorage.set(key, value);
    },
  },
}));

import {
  ANALYTICS_CONSENT_STORAGE_KEY,
  analyticsConsentDecided,
  hasAnalyticsConsent,
  loadAnalyticsConsent,
  resetAnalyticsConsentForTests,
  setAnalyticsConsent,
} from '../analyticsConsent';
import { installTrafficTransport } from '../trafficTransport';
import {
  flushTrafficReportsForTests,
  noteProfileVisitOrigin,
  reportLinkClick,
  reportProfileVisit,
  resetTrafficReporterForTests,
} from '../trafficReporter';

beforeEach(() => {
  mockPost.mockClear();
  mockStorage.clear();
  resetAnalyticsConsentForTests();
  resetTrafficReporterForTests();
  installTrafficTransport();
});

describe('traffic reporter', () => {
  it('sends nothing while consent is off, which is the default', async () => {
    await loadAnalyticsConsent();
    expect(hasAnalyticsConsent()).toBe(false);
    expect(await analyticsConsentDecided()).toBe(false);
    reportLinkClick('post-1');
    reportProfileVisit('profile-1');
    await flushTrafficReportsForTests();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('with consent, batches events, credits the originating post and skips a repeat visit', async () => {
    await setAnalyticsConsent(true);
    expect(mockStorage.get(ANALYTICS_CONSENT_STORAGE_KEY)).toMatchObject({ granted: true });

    noteProfileVisitOrigin('profile-1', 'post-1');
    reportProfileVisit('profile-1');
    reportProfileVisit('profile-1');
    reportLinkClick('post-1');
    await flushTrafficReportsForTests();

    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledWith('/statistics/events', {
      events: [
        { type: 'profile_visit', profileId: 'profile-1', fromPostId: 'post-1' },
        { type: 'profile_visit', profileId: 'profile-1' },
        { type: 'link_click', postId: 'post-1' },
      ],
    });
  });

  it('drops what is queued when consent is turned off before it is sent', async () => {
    await setAnalyticsConsent(true);
    reportLinkClick('post-1');
    await setAnalyticsConsent(false);
    await flushTrafficReportsForTests();
    expect(mockPost).not.toHaveBeenCalled();
    expect(await analyticsConsentDecided()).toBe(true);
  });
});
