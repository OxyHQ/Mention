import { describe, expect, it } from 'bun:test';
import { actorProfilePageUrl } from '../../../connectors/activitypub/actorProfilePage';

/**
 * The HTML profile page an ActivityPub actor names (`url`), kept only when
 * Mention can vouch for it: a federated profile's `rel=canonical` names it, so
 * a page on another host, a non-https URL or a non-HTML link must never get
 * through. Anything that fails is NO page, never a guess.
 */

const ACTOR = 'https://mastodon.social/users/alice';

describe('actorProfilePageUrl', () => {
  it("keeps Mastodon's string url, the page on the actor's own host", () => {
    expect(actorProfilePageUrl({ url: 'https://mastodon.social/@alice' }, ACTOR)).toBe(
      'https://mastodon.social/@alice',
    );
  });

  it('reads a Link, and the first HTML entry of a list', () => {
    expect(
      actorProfilePageUrl(
        { url: { type: 'Link', href: 'https://mastodon.social/@alice', mediaType: 'text/html' } },
        ACTOR,
      ),
    ).toBe('https://mastodon.social/@alice');
    expect(
      actorProfilePageUrl(
        {
          url: [
            {
              type: 'Link',
              href: 'https://mastodon.social/@alice.rss',
              mediaType: 'application/rss+xml',
            },
            {
              type: 'Link',
              href: 'https://mastodon.social/@alice',
              mediaType: 'text/html; charset=utf-8',
            },
          ],
        },
        ACTOR,
      ),
    ).toBe('https://mastodon.social/@alice');
  });

  it("treats www. as the actor's own host (Threads)", () => {
    expect(
      actorProfilePageUrl(
        { url: 'https://www.threads.net/@alice' },
        'https://threads.net/ap/users/17841400000000000/',
      ),
    ).toBe('https://www.threads.net/@alice');
  });

  it('refuses a page on another host, even a plausible one', () => {
    expect(actorProfilePageUrl({ url: 'https://evil.example/@alice' }, ACTOR)).toBeUndefined();
    expect(actorProfilePageUrl({ url: 'https://x.com/alice' }, ACTOR)).toBeUndefined();
    expect(
      actorProfilePageUrl({ url: 'https://mastodon.social.evil.example/@alice' }, ACTOR),
    ).toBeUndefined();
  });

  it('refuses http, credentials, an explicit port and non-URLs', () => {
    for (const url of [
      'http://mastodon.social/@alice',
      'https://user:pass@mastodon.social/@alice',
      'https://mastodon.social:8443/@alice',
      'javascript:alert(1)',
      '/@alice',
      `https://mastodon.social/${'a'.repeat(2100)}`,
    ]) {
      expect(actorProfilePageUrl({ url }, ACTOR)).toBeUndefined();
    }
  });

  it('names no page when the actor states none, or only a non-HTML one', () => {
    expect(actorProfilePageUrl({}, ACTOR)).toBeUndefined();
    expect(actorProfilePageUrl({ url: null }, ACTOR)).toBeUndefined();
    expect(actorProfilePageUrl({ url: 42 }, ACTOR)).toBeUndefined();
    expect(
      actorProfilePageUrl(
        { url: { href: 'https://mastodon.social/@alice.rss', mediaType: 'application/rss+xml' } },
        ACTOR,
      ),
    ).toBeUndefined();
  });

  it('never falls back past a first HTML entry that failed the host check', () => {
    expect(
      actorProfilePageUrl(
        { url: ['https://evil.example/@alice', 'https://mastodon.social/@alice'] },
        ACTOR,
      ),
    ).toBeUndefined();
  });
});
