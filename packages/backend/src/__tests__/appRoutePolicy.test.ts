import { describe, expect, it } from 'bun:test';
import { appRouteLabel, appRoutePolicy } from '../services/webshell/appRoutePolicy';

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
