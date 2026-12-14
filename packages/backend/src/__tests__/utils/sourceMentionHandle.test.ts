import { describe, expect, it } from 'bun:test';
import {
  profileAcctFromLink,
  sourceMentionHandle,
} from '../../utils/federation/sourceMentionHandle';

describe('profileAcctFromLink', () => {
  it.each([
    ['https://x.com/bots', 'bots@x.com'],
    ['https://x.com/SawyerMerritt', 'sawyermerritt@x.com'],
    ['https://bird.makeup/users/bots', 'bots@x.com'],
    ['https://bird.makeup/@bots', 'bots@x.com'],
    ['https://bsky.app/profile/pfrazee.com', 'pfrazee.com@bsky.social'],
    ['https://bsky.app/profile/alice.bsky.social', 'alice@bsky.social'],
    ['https://mastodon.social/@Ana', 'ana@mastodon.social'],
    ['https://bridge.example/@ana@other.example/', 'ana@other.example'],
  ])('%s names %s', (link, acct) => {
    expect(profileAcctFromLink(link)).toBe(acct);
  });

  it.each([
    'https://host.example/users/1234',
    'https://bsky.app/profile/did:plc:ragtjsm2j2vknwkz3zp4oxrd',
    'https://mastodon.social/@ana?x=1',
    'https://me@mastodon.social/@ana',
    'https://mastodon.social:8443/@ana',
    'https://localhost/@ana',
    'ftp://mastodon.social/@ana',
    'not a link',
  ])('%s names no account', (link) => {
    expect(profileAcctFromLink(link)).toBeUndefined();
  });
});

describe('sourceMentionHandle', () => {
  it('opens the account its link names, whatever the label says', () => {
    expect(sourceMentionHandle('@bots@x.com', 'https://x.com/bots')).toBe('bots@x.com');
    expect(sourceMentionHandle('@someone@x.com', 'https://x.com/bots')).toBe('bots@x.com');
  });

  it('reads a Bluesky DID link by its label, the handle the post wrote', () => {
    const did = 'https://bsky.app/profile/did:plc:abc123';
    expect(sourceMentionHandle('@alice.bsky.social', did)).toBe('alice@bsky.social');
    expect(sourceMentionHandle('@gothamist.com', did)).toBe('gothamist.com@bsky.social');
    expect(sourceMentionHandle('@not a handle', did)).toBeUndefined();
  });

  it('reads an opaque actor link by its label only on that link’s own server', () => {
    expect(sourceMentionHandle('@ana@social.example', 'https://social.example/users/9')).toBe(
      'ana@social.example',
    );
    expect(sourceMentionHandle('@elonmusk@x.com', 'https://other.example/users/9')).toBeUndefined();
    expect(sourceMentionHandle('@Some Group', 'https://host.example/users/1')).toBeUndefined();
  });
});
