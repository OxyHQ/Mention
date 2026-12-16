import { describe, expect, it } from 'bun:test';
import { appRouteLabel, appRoutePolicy } from '../services/webshell/appRoutePolicy';
import { mapAppRouteOg } from '../services/webshell/webShellRenderer';
import { STATIC_PAGES } from '../services/webshell/seoSitemap';

describe('apex app route policy', () => {
  it('names a route for its title, and none for a path no route answers', () => {
    expect(appRouteLabel('/settings/privacy')).toBe('Settings');
    expect(appRouteLabel('/starter-packs')).toBe('Starter packs');
    expect(appRouteLabel('/random-garbage-xyz')).toBeUndefined();
    expect(appRouteLabel('/c/news')).toBeUndefined();
  });

  it('serves a path no route answers as a real 404', () => {
    expect(appRoutePolicy('/random-garbage-xyz')).toEqual({ status: 404, noindex: true });
    expect(appRoutePolicy('/nodeinfo/9.9')).toEqual({ status: 404, noindex: true });
    expect(appRoutePolicy('/index.html')).toEqual({ status: 404, noindex: true });
    // The retired `/mention?uri=`: one whose link names an account is a 301 to its page first.
    expect(appRoutePolicy('/mention')).toEqual({ status: 404, noindex: true });
  });

  it('indexes only what the web shell renders with its own content', () => {
    for (const path of [
      '/',
      '/@nate/media',
      '/explore',
      '/p/1',
      '/hashtag/cats',
      '/watch',
      '/watch/1',
      '/watch/films',
    ]) {
      expect(appRoutePolicy(path)).toEqual({ status: 200, noindex: false });
    }
  });

  it('marks a moderation appeal screen noindex: a private decision, never a page for a search engine', () => {
    for (const path of ['/moderation/appeal/stmt-1', '/moderation/appeal/s%201']) {
      expect(appRoutePolicy(path)).toEqual({ status: 200, noindex: true });
    }
  });

  it('marks every route without a frame, signed-in tools, forms and post lists noindex', () => {
    for (const path of [
      '/videos',
      '/watch/1/extra',
      '/lists',
      '/lists/create',
      '/events',
      '/feeds',
      '/feeds/1/edit',
      '/jobs',
      '/jobs/1/apply',
      '/communities',
      '/starter-packs',
      '/starter-packs/1',
      '/t/cats',
      '/topic-context/example-topic/example-stat',
      '/settings',
      '/settings/privacy',
      '/search',
      '/compose',
      '/activity',
      '/activity/pokes',
      '/chat',
      '/chat/0190f2a4-6b1c-7e2a-9c3d-1f2e3a4b5c6d',
      '/p/1/quotes',
      '/explore/trending',
    ]) {
      expect(appRoutePolicy(path), path).toEqual({ status: 200, noindex: true });
    }
  });

  it("never indexes a moderation decision: an appeal page is noindex whatever its id, in the header and in the page's robots meta", () => {
    for (const path of [
      '/moderation/appeal/stmt-1',
      '/moderation/appeal/s%201',
      '/moderation/appeal/0190F2A4-6B1C-7E2A-9C3D-1F2E3A4B5C6D',
      '/moderation/appeal/stmt-1/',
      '/moderation/labelers',
    ]) {
      const policy = appRoutePolicy(path);
      expect(policy, path).toEqual({ status: 200, noindex: true });
      expect(mapAppRouteOg(path, appRouteLabel(path), policy.noindex).robots, path).toBe(
        'noindex,follow',
      );
    }
  });

  it('lists in the static sitemap only pages that are indexed, and no moderation page', () => {
    for (const path of STATIC_PAGES) {
      expect(appRoutePolicy(path), path).toEqual({ status: 200, noindex: false });
      expect(path.startsWith('/moderation'), path).toBe(false);
    }
  });

  it('answers channels, moved to Allo, with a 404 and no redirect', () => {
    for (const path of [
      '/channels',
      '/channels/news',
      '/c',
      '/c/news',
      '/c/news/',
      '/c/news/about',
      '/c/news/posts',
      '/c/news/settings',
      '/c/news/insights',
      '/c/news/shop',
    ]) {
      expect(appRoutePolicy(path), path).toEqual({ status: 404, noindex: true });
    }
  });
});
