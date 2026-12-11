import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';

function source(relativePath: string): string {
  return readFileSync(new URL(`../../${relativePath}`, import.meta.url), 'utf8');
}

describe('costly authenticated route rate-limit registration', () => {
  it('bounds owner edit-source reads with the post-view budget', () => {
    expect(source('routes/posts.ts')).toContain(
      "router.get('/:id/edit-source', ...postViewRateLimiters, getPostEditSource)",
    );
  });

  it('mounts the dedicated search budget before any search handler', () => {
    const searchSource = source('routes/search.ts');
    // Either quote style, so formatting cannot decide the verdict.
    const firstSearchHandler = searchSource.search(/router\.get\(\s*['"]\/['"]/);
    expect(firstSearchHandler).toBeGreaterThan(-1);
    expect(searchSource.indexOf('router.use(searchRateLimiter)')).toBeGreaterThan(-1);
    expect(searchSource.indexOf('router.use(searchRateLimiter)')).toBeLessThan(firstSearchHandler);
  });

  it('bounds public profile resolutions before attacker-controlled cache keys are read', () => {
    const webShellSource = source('routes/webShell.routes.ts');

    expect(webShellSource).toContain(
      "namedRoutePattern(/^\\/@([^/]+)(?:\\/.*)?$/, '/@:handle'),\n  webShellRateLimiter,",
    );
    expect(webShellSource).toContain(
      "namedRoutePattern(/^\\/c\\/([^/]+)(\\/about)?\\/?$/, '/c/:handle'),\n  webShellRateLimiter,",
    );
  });
});
