import { describe, expect, it, vi } from 'vitest';

/**
 * The main service after the Move (docs/mention-org-vacate-earth.md): the canonical identity is
 * mention.org, and mention.earth (`FEDERATION_ALSO_KNOWN_AS_DOMAIN`) is the old one, whose actor and
 * object ids remote servers still hold. Its ids stay ours, and what names an old actor is signed
 * with that actor's key.
 */

const mocks = vi.hoisted(() => ({
  getPublicKey: vi.fn(async (username: string, domain = 'mention.org') => ({
    keyId: `https://${domain}/ap/users/${username}#main-key`,
    publicKeyPem: 'pem',
  })),
  signViaOxy: vi.fn(async () => 'signature'),
  safeFetch: vi.fn(async () => ({ status: 202, response: { destroy: () => undefined } })),
}));

vi.mock('../../../config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../config')>();
  return {
    ...actual,
    config: {
      ...actual.config,
      federation: {
        ...actual.config.federation,
        domain: 'mention.org',
        actorDomain: 'mention.org',
        alsoKnownAsDomain: 'mention.earth',
        movedToDomain: undefined,
      },
    },
  };
});

vi.mock('../../../connectors/activitypub/crypto', () => ({
  getPublicKey: mocks.getPublicKey,
  signViaOxy: mocks.signViaOxy,
}));

vi.mock('../../../services/federation/publicationPolicy', () => ({
  authorizeFederationDelivery: async () => true,
}));

vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  safeFetch: mocks.safeFetch,
  assertSafePublicUrl: async () => ({ ok: true }),
}));

const constants = await import('../../../connectors/activitypub/constants');
const { deliverSignedActivity } = await import('../../../connectors/activitypub/delivery.service');

describe('the old identity on the new one', () => {
  it('recognises local posts on both domains and nowhere else', () => {
    expect(
      constants.extractLocalPostIdFromApUri('https://mention.org/ap/users/nate/posts/p1'),
    ).toBe('p1');
    expect(
      constants.extractLocalPostIdFromApUri('https://mention.earth/ap/users/nate/posts/p2'),
    ).toBe('p2');
    expect(
      constants.extractLocalPostIdFromApUri('https://mastodon.social/ap/users/nate/posts/p3'),
    ).toBeNull();
  });

  it('never treats an old actor as a remote account', () => {
    expect(constants.isBlockedDomain('mention.earth')).toBe(true);
    expect(constants.isBlockedDomain('mention.org')).toBe(true);
    expect(constants.isBlockedDomain('mastodon.social')).toBe(false);
    expect(constants.isLegacyActorUri('https://mention.earth/ap/users/nate')).toBe(true);
    expect(constants.isLegacyActorUri('https://mention.org/ap/users/nate')).toBe(false);
    expect(constants.isLegacyActorUri('https://mention.earth/ap/users/nate/posts/p1')).toBe(false);
  });

  it('builds the old twin of an activity with every id of ours moved and nothing else', () => {
    const activity = {
      id: 'https://mention.org/ap/users/nate/posts/p1/delete',
      type: 'Delete',
      actor: 'https://mention.org/ap/users/nate',
      cc: ['https://mention.org/ap/users/nate/followers'],
      tag: [{ href: 'https://mention.org/hashtag/news' }],
      object: { id: 'https://mention.org/ap/users/nate/posts/p1', type: 'Tombstone' },
    };
    expect(constants.legacyTwinActivity(activity)).toEqual({
      id: 'https://mention.earth/ap/users/nate/posts/p1/delete',
      type: 'Delete',
      actor: 'https://mention.earth/ap/users/nate',
      cc: ['https://mention.earth/ap/users/nate/followers'],
      tag: [{ href: 'https://mention.org/hashtag/news' }],
      object: { id: 'https://mention.earth/ap/users/nate/posts/p1', type: 'Tombstone' },
    });
    expect(
      constants.legacyTwinActivity({ actor: 'https://mastodon.social/users/a' }),
    ).toBeUndefined();
  });

  it('signs an old actor’s activity with the old key and a new one with the new key', async () => {
    const inbox = 'https://mastodon.social/inbox';
    await deliverSignedActivity(
      {
        id: 'https://mention.earth/ap/users/nate#moves/mention.org',
        type: 'Move',
        actor: 'https://mention.earth/ap/users/nate',
      },
      inbox,
      'u1',
      'nate',
    );
    expect(mocks.getPublicKey).toHaveBeenLastCalledWith('nate', 'mention.earth');
    expect(mocks.signViaOxy).toHaveBeenLastCalledWith(
      'https://mention.earth/ap/users/nate#main-key',
      expect.any(String),
    );

    await deliverSignedActivity(
      {
        id: 'https://mention.org/ap/users/nate/posts/p1/activity',
        type: 'Create',
        actor: 'https://mention.org/ap/users/nate',
      },
      inbox,
      'u1',
      'nate',
    );
    expect(mocks.getPublicKey).toHaveBeenLastCalledWith('nate');
    expect(mocks.signViaOxy).toHaveBeenLastCalledWith(
      'https://mention.org/ap/users/nate#main-key',
      expect.any(String),
    );
  });
});
