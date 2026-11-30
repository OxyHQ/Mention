import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AP_CONTEXT } from '@oxy.so/federation';
import { FEDERATION_DOMAIN } from '../../connectors/activitypub/constants';
const mocks = vi.hoisted(() => ({
  mayFederate: vi.fn(),
  policies: vi.fn(),
  load: vi.fn(),
  decisions: vi.fn(),
  profile: vi.fn(),
  closedAudience: vi.fn(),
}));
vi.mock('../../db/userProfile/profileAudience', () => ({
  accountsWithClosedAudience: mocks.closedAudience,
}));
vi.mock('../../services/posts/access/postPublicationPolicy', () => ({
  authorsMayFederate: mocks.mayFederate,
  authorPublicationPolicies: mocks.policies,
  postAuthorIds: (post: { oxyUserId: string; authorship?: { oxyUserId: string }[] }) => [
    ...new Set([post.oxyUserId, ...(post.authorship ?? []).map((author) => author.oxyUserId)]),
  ],
}));
vi.mock('../../db/posts/postRepository', () => ({ loadPostRecord: mocks.load }));
vi.mock('../../services/posts/access/postSafetyAccess', () => ({
  loadPostSafetyDecisions: mocks.decisions,
}));
vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ safety: { profileAccess: mocks.profile } }),
}));
import { authorizeFederationDelivery } from '../../services/federation/publicationPolicy';
const actor = `https://${FEDERATION_DOMAIN}/ap/users/alice`;
const note = `${actor}/posts/post-1`;
const policy = {
  publicationAllowed: true,
  requiredAudience: null,
  collaborationAllowed: true,
  federationAllowed: true,
  policyVersion: '2',
};
const post = {
  id: 'post-1',
  oxyUserId: 'alice-account',
  authorship: [{ oxyUserId: 'alice-account' }],
  status: 'published',
  visibility: 'public',
};
const create = () => ({
  '@context': AP_CONTEXT,
  id: `${note}/create`,
  type: 'Create',
  actor,
  object: { id: note, type: 'Note', content: 'Public text' },
});
const authorize = (activity: Record<string, unknown>) =>
  authorizeFederationDelivery({ activity, senderAccountId: 'alice-account' });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.mayFederate.mockResolvedValue(true);
  mocks.load.mockResolvedValue(post);
  mocks.policies.mockResolvedValue(new Map([['alice-account', policy]]));
  mocks.decisions.mockResolvedValue(
    new Map([['post-1', { allowed: true, reason: 'allowed', policyVersion: '2' }]]),
  );
  mocks.profile.mockResolvedValue({ allowed: true, reason: 'public', policyVersion: '2' });
  mocks.closedAudience.mockResolvedValue(new Set());
});
describe('persisted-resource federation authorization', () => {
  it('permits a current public persisted post, then refuses revoked coauthor or private audience', async () => {
    expect(await authorize(create())).toBe(true);
    expect(
      await authorize({
        ...create(),
        object: { id: note, type: 'Question', oneOf: [{ type: 'Note', name: 'Yes' }] },
      }),
    ).toBe(true);
    mocks.policies.mockResolvedValue(
      new Map([
        ['alice-account', { ...policy, federationAllowed: false, requiredAudience: 'private' }],
      ]),
    );
    expect(await authorize(create())).toBe(false);
    mocks.policies.mockResolvedValue(new Map([['alice-account', policy]]));
    mocks.load.mockResolvedValue({ ...post, visibility: 'private' });
    expect(await authorize(create())).toBe(false);
  });
  it('keeps a private or followers-only profile home: its posts and its boosts', async () => {
    mocks.closedAudience.mockResolvedValue(new Set(['alice-account']));
    expect(await authorize(create())).toBe(false);
    expect(await authorize({ id: `${note}/announce`, type: 'Announce', actor, object: note })).toBe(
      false,
    );
  });
  it.each(['https://foreign.example/note/1', `https://${FEDERATION_DOMAIN}/unknown`])(
    'refuses unbound Create and Update Note resources: %s',
    async (id) => {
      for (const type of ['Create', 'Update'])
        expect(await authorize({ ...create(), type, object: { id, type: 'Note' } })).toBe(false);
      expect(mocks.load).not.toHaveBeenCalled();
    },
  );
  it('refuses missing rows and a trusted sender who is not a persisted author', async () => {
    mocks.load.mockResolvedValue(null);
    expect(await authorize(create())).toBe(false);
    mocks.load.mockResolvedValue({ ...post, oxyUserId: 'someone-else', authorship: [] });
    expect(await authorize(create())).toBe(false);
  });
  it('allows a known Follow and public actor Update, but propagates authority failures', async () => {
    expect(
      await authorize({
        '@context': AP_CONTEXT,
        id: `actor/follow/1`,
        type: 'Follow',
        actor,
        object: 'https://remote.example/bob',
      }),
    ).toBe(false);
    // The shared engine's `sendFollow` sends the bare AS2 context.
    expect(
      await authorize({
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: `${actor}/follow/1`,
        type: 'Follow',
        actor,
        object: 'https://remote.example/bob',
      }),
    ).toBe(true);
    const update = {
      ...create(),
      type: 'Update',
      object: { id: actor, type: 'Person', name: 'Alice' },
    };
    expect(await authorize(update)).toBe(true);
    mocks.profile.mockResolvedValue({ allowed: false, reason: 'private', policyVersion: '2' });
    expect(await authorize(update)).toBe(false);
    mocks.mayFederate.mockRejectedValue(new Error('authority unavailable'));
    await expect(authorize(create())).rejects.toThrow('authority unavailable');
  });
  it('permits only narrow reference-only retractions after enrollment', async () => {
    mocks.mayFederate.mockResolvedValue(false);
    const deletion = {
      '@context': AP_CONTEXT,
      id: `${note}/delete`,
      type: 'Delete',
      actor,
      object: { id: note, type: 'Tombstone' },
    };
    expect(await authorize(deletion)).toBe(true);
    for (const field of ['content', 'summary', 'name', 'attachment']) {
      expect(await authorize({ ...deletion, [field]: 'private data' })).toBe(false);
      expect(
        await authorize({ ...deletion, object: { ...deletion.object, [field]: 'private data' } }),
      ).toBe(false);
    }
    const undo = {
      ...deletion,
      type: 'Undo',
      object: { id: `${actor}/likes/1`, type: 'Like', actor, object: note },
    };
    expect(await authorize(undo)).toBe(true);
    expect(await authorize({ ...undo, object: { ...undo.object, summary: 'private data' } })).toBe(
      false,
    );
    expect(mocks.mayFederate).not.toHaveBeenCalled();
  });

  // Written out here, not read from the module under test: these are the values
  // the two published engine versions put in a queued activity.
  const terms33 = {
    alsoKnownAs: { '@id': 'as:alsoKnownAs', '@type': '@id' },
    sensitive: 'as:sensitive',
    toot: 'http://joinmastodon.org/ns#',
    votersCount: 'toot:votersCount',
    misskey: 'https://misskey-hub.net/ns#',
    fedibird: 'http://fedibird.com/ns#',
    quote: { '@id': 'https://w3id.org/fep/044f#quote', '@type': '@id' },
    quoteUri: { '@id': 'fedibird:quoteUri', '@type': '@id' },
    quoteUrl: { '@id': 'as:quoteUrl', '@type': '@id' },
    _misskey_quote: { '@id': 'misskey:_misskey_quote', '@type': '@id' },
    Link: 'as:Link',
  };
  const published = (terms: Record<string, unknown>) => [
    'https://www.w3.org/ns/activitystreams',
    'https://w3id.org/security/v1',
    terms,
  ];
  const context33 = published(terms33);
  // The queue holds the value as built, so the key order is part of it.
  const { alsoKnownAs, ...laterTerms33 } = terms33;
  const context34 = published({
    alsoKnownAs,
    movedTo: { '@id': 'as:movedTo', '@type': '@id' },
    ...laterTerms33,
  });
  const queuedUndo = (context: unknown) => ({
    '@context': context,
    id: `${actor}/follows/1/undo`,
    type: 'Undo',
    actor,
    object: { id: `${actor}/follows/1`, type: 'Follow', actor, object: note },
  });

  it.each([
    ['3.3.0', context33],
    ['3.4.0', context34],
  ])('delivers a queued activity built with the %s context', async (_version, context) => {
    mocks.mayFederate.mockResolvedValue(false);
    expect(await authorize(queuedUndo(context))).toBe(true);
  });

  it('refuses a context the engine does not emit', async () => {
    mocks.mayFederate.mockResolvedValue(false);
    const [as, security] = context34;
    for (const context of [
      published({ ...terms33, extra: 'as:extra' }),
      published({ ...terms33, sensitive: 'as:other' }),
      [security, as, terms33],
    ]) {
      expect(await authorize(queuedUndo(context))).toBe(false);
    }
  });

  // A dependency bump that changes the context must list the new value, and keep
  // the old one while queued activities built with it remain.
  it('lists the context of the installed engine', () => {
    expect([context33, context34]).toContainEqual(AP_CONTEXT);
  });

  // The upgrade to the 3.4.0 engine: what the 3.3.0 release left queued is no
  // longer the installed context, and is delivered all the same.
  it('delivers what the 3.3.0 release queued, on the 3.4.0 engine', async () => {
    expect(AP_CONTEXT).toEqual(context34);
    const follow = { id: `${actor}/follows/1`, type: 'Follow', actor, object: note };
    const envelope = { '@context': context33, actor };
    for (const activity of [
      queuedUndo(context33),
      { ...envelope, id: `${note}/delete`, type: 'Delete', object: note },
      { ...envelope, id: `${actor}/accepts/1`, type: 'Accept', object: follow },
    ]) {
      expect(await authorize(activity)).toBe(true);
    }
  });
});
