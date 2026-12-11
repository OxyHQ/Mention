import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `PUT /profile/settings/:userId` — the settings of an account the caller
 * OPERATES rather than owns.
 *
 * It exists because a channel account has no login: nobody can ever authenticate
 * AS one, so `PUT /profile/settings` (which resolves its target from the
 * authenticated subject) can never reach a channel's settings. Without this route
 * the `signPosts` toggle is a control that writes nowhere.
 *
 * The route is exercised through the REAL handler with an in-memory store, so
 * these assert behaviour and not the shape of a mock. Mocks mirror
 * `profileSettingsFediverseLanguage.test.ts` — the real `userSettings` module
 * pulls `mediaResolver -> oxyHelpers -> the server entrypoint`, a circular import.
 */

const store = new Map<string, Record<string, unknown>>();
const CALLER = 'user-1';
const CHANNEL = 'channel-account-1';
const OTHER_CHANNEL = 'channel-account-2';
const ORGANIZATION = 'organization-account-1';

function getDoc(oxyUserId: string): Record<string, unknown> {
  let doc = store.get(oxyUserId);
  if (!doc) {
    doc = { oxyUserId };
    store.set(oxyUserId, doc);
  }
  return doc;
}

// The paths here come from the route's own `$set`, but a helper that walks a
// dotted path and assigns is a prototype-pollution primitive whatever feeds it,
// and CodeQL reads it as one. Same guard the sibling settings tests carry.
const FORBIDDEN_DOT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function setDot(obj: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (FORBIDDEN_DOT_KEYS.has(parts[i])) return;
    const next = cur[parts[i]];
    if (typeof next !== 'object' || next === null) cur[parts[i]] = {};
    cur = cur[parts[i]] as Record<string, unknown>;
  }
  const last = parts[parts.length - 1];
  if (FORBIDDEN_DOT_KEYS.has(last)) return;
  cur[last] = value;
}

vi.mock('@oxy.so/core/server', () => ({
  requireOxyAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    (req as express.Request & { user?: { id: string }; accessToken?: string }).user = {
      id: CALLER,
    };
    (req as express.Request & { accessToken?: string }).accessToken = 'test-token';
    next();
  },
  getRequiredOxyUserId: (req: express.Request & { user?: { id: string } }) => req.user?.id ?? '',
}));

/**
 * The settings STORE, faked at the repository seam rather than at the database.
 *
 * `updateUserSettings` takes the same dotted paths the legacy-store `$set` took, so the
 * fake stays a path-walking assignment and the assertions still read the shape
 * the route wrote. What it must NOT do is normalize the path: the route writes
 * `channelAccount.signPosts` (the settings path this repository maps to the
 * `channel_account_sign_posts` column) while the WIRE says `channel.signPosts`,
 * and a fake that quietly accepted either would stop telling the two apart.
 */
vi.mock('../../db/userProfile/userSettingsRepository', () => ({
  updateUserSettings: vi.fn(
    async (
      oxyUserId: string,
      update: { set?: Record<string, unknown>; unset?: Record<string, ''> },
    ) => {
      const doc = getDoc(oxyUserId);
      for (const [path, value] of Object.entries(update.set ?? {})) setDot(doc, path, value);
      for (const path of Object.keys(update.unset ?? {})) setDot(doc, path, undefined);
      return JSON.parse(JSON.stringify(doc));
    },
  ),
  loadUserSettings: vi.fn(async (oxyUserId: string) => store.get(oxyUserId) ?? null),
  ensureUserSettings: vi.fn(async (oxyUserId: string) =>
    JSON.parse(JSON.stringify(getDoc(oxyUserId))),
  ),
  UnknownSettingsPathError: class UnknownSettingsPathError extends Error {},
}));

/**
 * The authorization gate is mocked, not reimplemented: it is unit-tested in
 * `publishAsAccount`'s own suite, and what THIS route has to get right is that it
 * consults that gate at all, honours its status codes, and refuses a target the
 * gate ALLOWS but whose kind makes `channel.signPosts` meaningless — the caller's
 * own account, and (since the gate was widened) an organization the caller may
 * act for.
 */
// `vi.mock` is hoisted above every top-level statement, so the error class and
// the membership map have to be created inside `vi.hoisted` or the factory runs
// before they exist.
const gate = vi.hoisted(() => {
  class PublishAsAccessError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.name = 'PublishAsAccessError';
      this.status = status;
    }
  }
  return { PublishAsAccessError, operableKindOf: new Map<string, string>() };
});

vi.mock('../../services/accounts/publishAsAccount', () => ({
  PublishAsAccessError: gate.PublishAsAccessError,
  assertCanPublishAsAccount: vi.fn(
    async (params: { publishAsOxyUserId?: string | null; callerId?: string | null }) => {
      const target = params.publishAsOxyUserId?.trim();
      if (!target || target === params.callerId) {
        // The real gate resolves nothing when the target IS the caller, so it
        // answers with no kind. That `null` is what the route reads to refuse.
        return { authorId: params.callerId ?? null, authorKind: null };
      }
      const kind = gate.operableKindOf.get(target);
      if (!kind) {
        throw new gate.PublishAsAccessError(403, 'You are not a member of that account');
      }
      return { authorId: target, authorKind: kind };
    },
  ),
}));

vi.mock('../../utils/userSettings', () => ({
  buildSettingsResponseForViewer: (doc: unknown) => doc,
}));
vi.mock('../../utils/oxyHelpers', async () => ({
  ensureProfileMediaPublic: vi.fn().mockResolvedValue(undefined),
  ...(await import('../helpers/accountAccess')).rosterMocks(
    vi.fn(() => ({ listAccountMembers: vi.fn() })),
  ),
}));
vi.mock('../../utils/syraPodcast', () => ({ syraClient: {} }));
vi.mock('../../utils/privacyHelpers', () => ({
  canViewProfileDesign: vi.fn().mockResolvedValue(true),
}));
vi.mock('../../connectors/outboundFederation', () => ({ federateAsResolvedActor: vi.fn() }));

import profileSettingsRoutes from '../../routes/profileSettings';

const app = express();
app.use(express.json());
app.use('/profile', profileSettingsRoutes);

describe('PUT /profile/settings/:userId — an operated account', () => {
  beforeEach(() => {
    store.clear();
    gate.operableKindOf.clear();
    gate.operableKindOf.set(CHANNEL, 'channel');
    gate.operableKindOf.set(ORGANIZATION, 'organization');
    vi.clearAllMocks();
  });

  it('persists signPosts for a channel the caller operates', async () => {
    const res = await request(app)
      .put(`/profile/settings/${CHANNEL}`)
      .send({ channel: { signPosts: true } })
      .expect(200);

    expect(res.body.data).toEqual({ channel: { signPosts: true }, profileLayout: null });
    // Written against the CHANNEL's row, never the caller's — the whole point of
    // the route is that the target is not the authenticated subject.
    expect(store.get(CHANNEL)).toMatchObject({ channelAccount: { signPosts: true } });
    expect(store.has(CALLER)).toBe(false);
  });

  it('turns signPosts back off', async () => {
    await request(app)
      .put(`/profile/settings/${CHANNEL}`)
      .send({ channel: { signPosts: true } })
      .expect(200);
    const res = await request(app)
      .put(`/profile/settings/${CHANNEL}`)
      .send({ channel: { signPosts: false } })
      .expect(200);

    expect(res.body.data).toEqual({ channel: { signPosts: false }, profileLayout: null });
    expect(store.get(CHANNEL)).toMatchObject({ channelAccount: { signPosts: false } });
  });

  it("refuses an account the caller does not operate, with the gate's status", async () => {
    await request(app)
      .put(`/profile/settings/${OTHER_CHANNEL}`)
      .send({ channel: { signPosts: true } })
      .expect(403);

    expect(store.has(OTHER_CHANNEL)).toBe(false);
  });

  it("refuses the caller's own account — `channel.signPosts` means nothing there", async () => {
    await request(app)
      .put(`/profile/settings/${CALLER}`)
      .send({ channel: { signPosts: true } })
      .expect(400);

    expect(store.has(CALLER)).toBe(false);
  });

  /**
   * The hole the widened gate would otherwise open. `assertCanPublishAsAccount`
   * now ALLOWS an organization the caller may act for, so "the gate said yes" is
   * no longer the same statement as "this is a channel" — and `channel.signPosts`
   * is read by `PostHydrationService` for a `kind: 'channel'` author only, so
   * writing it anywhere else stores a control nothing will ever read.
   */
  it('refuses an ORGANIZATION the caller may act for — the gate allows it, the field means nothing there', async () => {
    await request(app)
      .put(`/profile/settings/${ORGANIZATION}`)
      .send({ channel: { signPosts: true } })
      .expect(400);

    expect(store.has(ORGANIZATION)).toBe(false);
  });

  /**
   * The fixtures that matter. `signPosts` decides whether the human who wrote a
   * post is DISCLOSED, so the check is `typeof === 'boolean'` and not a truthiness
   * test — and only a truthy NON-boolean tells those two apart. `true`/`false`/
   * absent all pass either version, so a suite made of those alone would stay
   * green against `Boolean(signPosts)`, which reads `"false"` as consent to
   * disclose.
   */
  it.each([
    ['the string "false"', 'false'],
    ['the string "true"', 'true'],
    ['the number 1', 1],
    ['an object', {}],
    ['null', null],
  ])('refuses %s rather than coercing it', async (_label, value) => {
    await request(app)
      .put(`/profile/settings/${CHANNEL}`)
      .send({ channel: { signPosts: value } })
      .expect(400);

    expect(store.has(CHANNEL)).toBe(false);
  });

  it('refuses a body with no channel block and no profileLayout', async () => {
    await request(app).put(`/profile/settings/${CHANNEL}`).send({}).expect(400);
    expect(store.has(CHANNEL)).toBe(false);
  });

  it("sets a channel's profileLayout, and null puts it back to the kind's default", async () => {
    const set = await request(app)
      .put(`/profile/settings/${CHANNEL}`)
      .send({ profileLayout: 'standard' })
      .expect(200);
    expect(set.body.data).toEqual({ channel: { signPosts: false }, profileLayout: 'standard' });
    expect(store.get(CHANNEL)).toMatchObject({ profileLayout: 'standard' });

    const cleared = await request(app)
      .put(`/profile/settings/${CHANNEL}`)
      .send({ profileLayout: null })
      .expect(200);
    expect(cleared.body.data).toEqual({ channel: { signPosts: false }, profileLayout: null });
    expect(store.get(CHANNEL)?.profileLayout).toBeUndefined();
  });

  it('sets the byline and the layout in one request', async () => {
    const res = await request(app)
      .put(`/profile/settings/${CHANNEL}`)
      .send({ channel: { signPosts: true }, profileLayout: 'publication' })
      .expect(200);
    expect(res.body.data).toEqual({ channel: { signPosts: true }, profileLayout: 'publication' });
  });

  /**
   * `profileLayout` is the page of any account the caller operates, so the
   * organization refused a byline above is allowed a layout — and its answer
   * carries no byline, which only a channel has.
   */
  it('sets the profileLayout of an ORGANIZATION the caller operates', async () => {
    const res = await request(app)
      .put(`/profile/settings/${ORGANIZATION}`)
      .send({ profileLayout: 'standard' })
      .expect(200);
    expect(res.body.data).toEqual({ profileLayout: 'standard' });
    expect(store.get(ORGANIZATION)).toMatchObject({ profileLayout: 'standard' });
  });

  it('still refuses a byline on an organization sent together with a layout', async () => {
    await request(app)
      .put(`/profile/settings/${ORGANIZATION}`)
      .send({ channel: { signPosts: true }, profileLayout: 'standard' })
      .expect(400);
    expect(store.has(ORGANIZATION)).toBe(false);
  });

  it("refuses the caller's own layout here — that goes through PUT /settings", async () => {
    await request(app)
      .put(`/profile/settings/${CALLER}`)
      .send({ profileLayout: 'publication' })
      .expect(400);
    expect(store.has(CALLER)).toBe(false);
  });

  it('refuses an account the caller does not operate, layout or not', async () => {
    await request(app)
      .put(`/profile/settings/${OTHER_CHANNEL}`)
      .send({ profileLayout: 'standard' })
      .expect(403);
    expect(store.has(OTHER_CHANNEL)).toBe(false);
  });

  it.each([
    ['a value that is no layout', 'channel'],
    ['a capitalised layout', 'Publication'],
    ['a number', 1],
    ['an object', {}],
  ])('refuses %s as a profileLayout', async (_label, value) => {
    await request(app)
      .put(`/profile/settings/${CHANNEL}`)
      .send({ profileLayout: value })
      .expect(400);
    expect(store.has(CHANNEL)).toBe(false);
  });
});

describe("PUT /profile/settings — the caller's own profileLayout", () => {
  beforeEach(() => {
    store.clear();
    vi.clearAllMocks();
  });

  it('stores a layout the owner picks, and null clears it', async () => {
    const set = await request(app)
      .put('/profile/settings')
      .send({ profileLayout: 'publication' })
      .expect(200);
    expect(set.body.data).toMatchObject({ profileLayout: 'publication' });
    expect(store.get(CALLER)).toMatchObject({ profileLayout: 'publication' });

    await request(app).put('/profile/settings').send({ profileLayout: null }).expect(200);
    expect(store.get(CALLER)?.profileLayout).toBeUndefined();
  });

  it.each([
    ['a value that is no layout', 'channel'],
    ['an empty string', ''],
    ['a boolean', true],
  ])('refuses %s', async (_label, value) => {
    await request(app).put('/profile/settings').send({ profileLayout: value }).expect(400);
    expect(store.has(CALLER)).toBe(false);
  });
});

/**
 * `GET /profile/settings/:userId/channel` — the READ half, and the reason it is a
 * separate endpoint from `GET /profile/settings/:userId`.
 *
 * Those two answer different questions. The bare route serves a VIEWER the
 * profile-design DTO, and `buildSettingsResponseForViewer` returns the stored
 * document only when `targetUserId === viewerUserId` — an equality that is
 * structurally unreachable for a channel, because `isDelegatedActAsEligibleKind` refuses
 * `channel`, so no session can ever be minted whose subject is one. Every other
 * exit of that serialiser is a fixed-key design DTO with no `channel` block, so an
 * operator who turned the byline ON read it back as OFF for as long as this screen
 * pointed there — while the stored value, and every post's byline, said otherwise.
 *
 * These assert the route through the REAL handler. Note the suite above mocks
 * `buildSettingsResponseForViewer` to the identity function, which is precisely
 * why it stayed green over that bug: the mock returns the whole document, so the
 * redaction that drops `channel` never ran in a test.
 */
describe('GET /profile/settings/:userId/channel — an operated channel', () => {
  beforeEach(() => {
    store.clear();
    gate.operableKindOf.clear();
    gate.operableKindOf.set(CHANNEL, 'channel');
    gate.operableKindOf.set(ORGANIZATION, 'organization');
    vi.clearAllMocks();
  });

  /**
   * THE regression test, and the fixture has to be ON.
   *
   * `false` is the default, so a test that stores `false` and expects `false`
   * cannot tell "reads the stored value" from "always answers false" — which is
   * exactly the broken behaviour. Only a stored `true` distinguishes them.
   */
  it('reads back a signPosts the operator turned ON', async () => {
    store.set(CHANNEL, { oxyUserId: CHANNEL, channelAccount: { signPosts: true } });

    const res = await request(app).get(`/profile/settings/${CHANNEL}/channel`).expect(200);

    expect(res.body.data).toEqual({ channel: { signPosts: true }, profileLayout: null });
  });

  it('reads back the layout an operator chose for the channel', async () => {
    store.set(CHANNEL, { oxyUserId: CHANNEL, profileLayout: 'standard' });

    const res = await request(app).get(`/profile/settings/${CHANNEL}/channel`).expect(200);

    expect(res.body.data).toEqual({ channel: { signPosts: false }, profileLayout: 'standard' });
  });

  it('reads back a signPosts that is off', async () => {
    store.set(CHANNEL, { oxyUserId: CHANNEL, channelAccount: { signPosts: false } });

    const res = await request(app).get(`/profile/settings/${CHANNEL}/channel`).expect(200);

    expect(res.body.data).toEqual({ channel: { signPosts: false }, profileLayout: null });
  });

  /**
   * A channel nobody has ever configured has no settings row at all. That is not
   * an error — it has simply never opted in — so it answers `false` rather than
   * 404ing a screen whose toggle is legitimately off.
   */
  it('answers false for a channel with no settings row', async () => {
    const res = await request(app).get(`/profile/settings/${CHANNEL}/channel`).expect(200);

    expect(res.body.data).toEqual({ channel: { signPosts: false }, profileLayout: null });
    // The read must not conjure a row for a channel that has none.
    expect(store.has(CHANNEL)).toBe(false);
  });

  /**
   * The fixture that tells `=== true` from `Boolean(signPosts)`, on the READ side.
   *
   * `true` / `false` / absent all agree under both readings, so a suite built from
   * those alone stays green against the loose one. A truthy NON-boolean is the one
   * shape that makes them disagree — and here the loose read would DISCLOSE the
   * human who wrote the post. The column is `Boolean` in the schema, so this can
   * only arrive from outside the legacy ODM (a migration, a manual repair), which is
   * exactly the case worth failing safe on.
   *
   * The seed spelling is part of the fixture. These store `channelAccount` — the
   * STORED path — because the route reads `settings?.channelAccount?.signPosts`
   * while the WIRE says `channel.signPosts`. Seeded under the wire path, the
   * value never reaches the check: every case reads `undefined`, answers
   * `false`, and passes against BOTH readings. The wrong spelling does not
   * weaken this block, it deletes it, and leaves it green.
   */
  it.each([
    ['the string "false"', 'false'],
    ['the string "true"', 'true'],
    ['the number 1', 1],
    ['an object', {}],
  ])('refuses to read %s as consent to name the writer', async (_label, value) => {
    store.set(CHANNEL, { oxyUserId: CHANNEL, channelAccount: { signPosts: value } });

    const res = await request(app).get(`/profile/settings/${CHANNEL}/channel`).expect(200);

    expect(res.body.data).toEqual({ channel: { signPosts: false }, profileLayout: null });
  });

  /**
   * Authorization is the SAME gate as the write, with the same status codes. The
   * asymmetry between how the two halves authorized is what produced the bug this
   * route fixes, so each refusal is pinned on both.
   */
  it("refuses an account the caller does not operate, with the gate's status", async () => {
    store.set(OTHER_CHANNEL, { oxyUserId: OTHER_CHANNEL, channelAccount: { signPosts: true } });

    await request(app).get(`/profile/settings/${OTHER_CHANNEL}/channel`).expect(403);
  });

  it("refuses the caller's own account — `channel.signPosts` means nothing there", async () => {
    store.set(CALLER, { oxyUserId: CALLER, channelAccount: { signPosts: true } });

    await request(app).get(`/profile/settings/${CALLER}/channel`).expect(400);
  });

  it('refuses an ORGANIZATION the caller may act for', async () => {
    store.set(ORGANIZATION, { oxyUserId: ORGANIZATION, channelAccount: { signPosts: true } });

    await request(app).get(`/profile/settings/${ORGANIZATION}/channel`).expect(400);
  });
});
