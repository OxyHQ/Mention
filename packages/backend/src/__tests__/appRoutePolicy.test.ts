import { describe, expect, it } from 'bun:test';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { APP_ROUTE_FIRST_SEGMENTS, appRoutePolicy } from '../services/webshell/appRoutePolicy';

const APP_DIR = join(import.meta.dir, '../../../frontend/app');

/** Every first URL segment the app's file routes start with (route groups removed). */
function appFirstSegments(dir: string): Set<string> {
  const segments = new Set<string>();
  for (const entry of readdirSync(dir)) {
    if (entry === '__tests__' || entry.startsWith('_') || entry.startsWith('+')) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (/^\(.+\)$/.test(entry)) {
        for (const segment of appFirstSegments(path)) segments.add(segment);
      } else {
        segments.add(entry);
      }
      continue;
    }
    const name = entry.replace(/(\.web|\.native|\.ios|\.android)?\.tsx?$/, '');
    if (name === entry || name === 'index') continue;
    segments.add(name);
  }
  return segments;
}

describe('apex app route policy', () => {
  it("names every first segment of the app's routes, so no page starts life as a 404", () => {
    const fromApp = [...appFirstSegments(APP_DIR)].filter((segment) => !segment.startsWith('['));
    expect([...APP_ROUTE_FIRST_SEGMENTS].sort()).toEqual(fromApp.sort());
  });

  it('serves a path no route answers as a real 404', () => {
    expect(appRoutePolicy('/random-garbage-xyz')).toEqual({ status: 404, noindex: true });
    expect(appRoutePolicy('/nodeinfo/9.9')).toEqual({ status: 404, noindex: true });
    expect(appRoutePolicy('/index.html')).toEqual({ status: 404, noindex: true });
  });

  it('indexes only what the web shell renders with its own content', () => {
    for (const path of ['/', '/@nate/media', '/explore', '/p/1', '/hashtag/cats', '/watch/1']) {
      expect(appRoutePolicy(path)).toEqual({ status: 200, noindex: false });
    }
  });

  it('marks every route without a frame, signed-in tools, forms and post lists noindex', () => {
    for (const path of [
      '/channels',
      '/videos',
      '/watch',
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
      '/p/1/quotes',
      '/c/news/settings',
      '/c/news/insights',
      '/explore/trending',
    ]) {
      expect(appRoutePolicy(path), path).toEqual({ status: 200, noindex: true });
    }
  });

  it('answers the retired channel family with a 404, keeping only its operator pages', () => {
    for (const path of [
      '/c',
      '/c/news',
      '/c/news/',
      '/c/news/about',
      '/c/news/posts',
      '/c/news/settings/x',
    ]) {
      expect(appRoutePolicy(path), path).toEqual({ status: 404, noindex: true });
    }
    for (const path of ['/c/news/settings', '/c/news/insights', '/c/news/shop']) {
      expect(appRoutePolicy(path).status, path).toBe(200);
    }
  });
});
