import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EthosStanding } from '../../services/ethos/standing';

const standings = new Map<string, EthosStanding>();
vi.mock('../../services/ethos/standing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/ethos/standing')>()),
  getEthosStanding: async (id: string) =>
    standings.get(id) ??
    (await importOriginal<typeof import('../../services/ethos/standing')>()).openStanding(id),
}));

import {
  assertEthosAllowsNativePost,
  assertFeatureAllowed,
  assertMayPost,
  ETHOS_FEATURE_LOCKED,
  ETHOS_POSTING_RESTRICTED,
  EthosRestrictionError,
  featureNotice,
  isEthosNegative,
  postContentHasLinks,
} from '../../services/ethos/gates';

function standing(over: Partial<EthosStanding> = {}): EthosStanding {
  return {
    userId: 'u',
    scoringEnabled: true,
    balance: 0,
    tier: 'new',
    canPost: true,
    features: { links: true, dmStrangers: true, createCommunity: true },
    appealUrl: null,
    ...over,
  };
}
const negative = (over: Partial<EthosStanding> = {}) =>
  standing({
    balance: -3,
    tier: 'negative',
    canPost: false,
    features: { links: false, dmStrangers: false, createCommunity: false },
    ...over,
  });

beforeEach(() => standings.clear());

describe('posting gate', () => {
  it('refuses a negative account with a code, and links to the appeal', async () => {
    const appealUrl = 'https://mention.org/moderation/appeal/stmt-1';
    standings.set('neg', negative({ appealUrl }));
    const error = await assertMayPost(['neg']).catch((e) => e);
    expect(error).toBeInstanceOf(EthosRestrictionError);
    expect(error).toMatchObject({
      statusCode: 403,
      code: ETHOS_POSTING_RESTRICTED,
      details: { appealUrl },
    });
    expect(error.message).toContain(appealUrl);
  });

  it('invents no appeal address when Oxy names none: Mention has no appeal screen without a decision', async () => {
    standings.set('neg', negative());
    const error = await assertMayPost(['neg']).catch((e) => e);
    expect(error).toBeInstanceOf(EthosRestrictionError);
    expect(error).toMatchObject({ statusCode: 403, code: ETHOS_POSTING_RESTRICTED, details: {} });
    expect(error.message).not.toMatch(/https?:|appeal/);
  });

  it('never locks out an account at exactly 0, nor one above it', async () => {
    standings.set('zero', standing({ balance: 0 }));
    standings.set('plus', standing({ balance: 40, tier: 'trusted' }));
    await expect(assertMayPost(['zero', 'plus'])).resolves.toBeUndefined();
  });

  it('is INERT while scoring is off, whatever the numbers say', async () => {
    standings.set('neg', negative({ scoringEnabled: false }));
    await expect(assertMayPost(['neg'])).resolves.toBeUndefined();
    await expect(
      assertEthosAllowsNativePost({
        authorIds: ['neg'],
        writerId: 'neg',
        content: { text: 'see https://example.com' },
      }),
    ).resolves.toBeUndefined();
    await expect(assertFeatureAllowed('neg', 'links')).resolves.toBeUndefined();
    expect(isEthosNegative(negative({ scoringEnabled: false }))).toBe(false);
  });

  it('is open for an account Oxy cannot say anything about', async () => {
    await expect(assertMayPost(['unknown', null, undefined])).resolves.toBeUndefined();
  });

  it('checks the account the post is published as AND the person who wrote it', async () => {
    standings.set('org', standing());
    standings.set('person', negative());
    await expect(assertMayPost(['org', 'person'])).rejects.toMatchObject({
      code: ETHOS_POSTING_RESTRICTED,
    });
  });
});

describe('extras (dynamic thresholds)', () => {
  it('locks links below the threshold, with what is needed and what is coming', async () => {
    standings.set(
      'low',
      standing({
        features: { links: false, dmStrangers: true, createCommunity: true },
        thresholds: {
          links: { current: 3, pending: { value: 6, effectiveAt: '2026-12-21T00:00:00.000Z' } },
          dmStrangers: { current: 0, pending: null },
          createCommunity: { current: 0, pending: null },
        },
      }),
    );
    const error = await assertFeatureAllowed('low', 'links').catch((e) => e);
    expect(error).toMatchObject({
      code: ETHOS_FEATURE_LOCKED,
      details: {
        feature: 'links',
        requiredEthos: 3,
        pending: { value: 6, effectiveAt: '2026-12-21T00:00:00.000Z' },
      },
    });
    await expect(assertFeatureAllowed('low', 'dmStrangers')).resolves.toBeUndefined();
  });

  it('offers the appeal beside the reason, as Oxy names it', async () => {
    standings.set(
      'low',
      standing({
        features: { links: false, dmStrangers: true, createCommunity: true },
        appealUrl: 'https://mention.org/moderation/appeals',
      }),
    );
    const error = await assertFeatureAllowed('low', 'links').catch((e) => e);
    expect(error.details).toMatchObject({
      feature: 'links',
      appealUrl: 'https://mention.org/moderation/appeals',
    });
  });

  it('leaves posting alone: a locked extra never stops a post without it', async () => {
    standings.set(
      'low',
      standing({ features: { links: false, dmStrangers: false, createCommunity: false } }),
    );
    await expect(
      assertEthosAllowsNativePost({
        authorIds: ['low'],
        writerId: 'low',
        content: { text: 'hello' },
      }),
    ).resolves.toBeUndefined();
    await expect(
      assertEthosAllowsNativePost({
        authorIds: ['low'],
        writerId: 'low',
        content: { text: 'read www.example.com' },
      }),
    ).rejects.toMatchObject({ code: ETHOS_FEATURE_LOCKED });
  });

  it('asks the exemption only once locked (a message to somebody who follows you)', async () => {
    const exempt = vi.fn(async () => true);
    standings.set('ok', standing());
    await assertFeatureAllowed('ok', 'dmStrangers', exempt);
    expect(exempt).not.toHaveBeenCalled();

    standings.set(
      'low',
      standing({ features: { links: true, dmStrangers: false, createCommunity: true } }),
    );
    await expect(assertFeatureAllowed('low', 'dmStrangers', exempt)).resolves.toBeUndefined();
    expect(exempt).toHaveBeenCalledOnce();
    await expect(
      assertFeatureAllowed('low', 'dmStrangers', async () => false),
    ).rejects.toMatchObject({ code: ETHOS_FEATURE_LOCKED });
  });

  it('says when a raised threshold will lock an extra the account still has', () => {
    const notice = featureNotice(
      standing({
        balance: 2,
        thresholds: {
          links: { current: 1, pending: { value: 4, effectiveAt: '2026-12-21T00:00:00.000Z' } },
          dmStrangers: { current: 0, pending: null },
          createCommunity: { current: 0, pending: null },
        },
      }),
      'links',
    );
    expect(notice).toMatchObject({
      state: 'ending',
      requiredEthos: 1,
      pending: { value: 4, effectiveAt: '2026-12-21T00:00:00.000Z' },
    });
    // above the raised value: nothing to say
    expect(
      featureNotice(
        standing({
          balance: 9,
          thresholds: {
            links: { current: 1, pending: { value: 4, effectiveAt: '2026-12-21T00:00:00.000Z' } },
            dmStrangers: { current: 0, pending: null },
            createCommunity: { current: 0, pending: null },
          },
        }),
        'links',
      ).state,
    ).toBe('available');
    // scoring off: nothing is ever "ending"
    expect(featureNotice(standing({ scoringEnabled: false, balance: 2 }), 'links').state).toBe(
      'available',
    );
  });
});

describe('links in a post', () => {
  it('finds a link in any author text, or a cited source', () => {
    expect(postContentHasLinks({ text: 'plain words' })).toBe(false);
    expect(postContentHasLinks({ text: 'see https://example.com/a' })).toBe(true);
    expect(
      postContentHasLinks({ variants: [{ source: 'author', text: 'visit example.org/page' }] }),
    ).toBe(true);
    expect(
      postContentHasLinks({ variants: [{ source: 'translation', text: 'https://x.test' }] }),
    ).toBe(false);
    expect(postContentHasLinks({ sources: [{ url: 'https://a.test' }] })).toBe(true);
  });
});
