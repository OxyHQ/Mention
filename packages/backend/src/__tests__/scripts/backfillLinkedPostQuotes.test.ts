import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PostType, PostVisibility } from '@mention/shared-types';
import { closePostgres, connectPostgres } from '../../db/postgres';
import { backfillLinkedPostQuotes } from '../../scripts/backfillLinkedPostQuotes';
import { OWN_POST_HOSTS } from '../../utils/ownPostLinks';
import { clearServiceScope, readPost, seedPost, serviceScope } from '../helpers/serviceFixtures';

/** The one-off that gives existing posts the quote their link names, against real rows. */

const scope = serviceScope('linked-post-quotes-backfill');
const HOST = OWN_POST_HOSTS[0];
const link = (id: string) => `https://${HOST}/p/${id}`;

async function seedText(text: string, overrides: Parameters<typeof seedPost>[1] = {}) {
  const post = await seedPost(scope, {
    content: { variants: [{ source: 'author', tag: 'en', text }] },
    ...overrides,
  });
  return post.id;
}

const quoteOf = async (id: string) => (await readPost(id))?.quoteOf;

beforeAll(() => connectPostgres());
afterEach(() => clearServiceScope(scope));
afterAll(() => closePostgres());

describe('backfillLinkedPostQuotes', () => {
  it('counts and writes nothing on a dry run, which is the default', async () => {
    const target = await seedText('the original');
    const post = await seedText(`look ${link(target)}`);
    expect(await backfillLinkedPostQuotes()).toEqual({
      candidates: 1,
      linking: 1,
      quotable: 1,
      written: 0,
    });
    expect(await quoteOf(post)).toBeNull();
  });

  it('links every spelling once, and leaves the rest of the post alone', async () => {
    const target = await seedText('the original');
    const text = `look ${link(target)}?utm_source=x`;
    const page = await seedText(text);
    const www = await seedText(`https://www.${HOST}/p/${target}`);
    const object = await seedText(`https://${HOST}/ap/users/alice/posts/${target}`);
    const card = await seedPost(scope, {
      content: {
        linkUrl: link(target),
        variants: [{ source: 'author', tag: 'en', text: 'a note with a link card' }],
      },
    });
    const before = await readPost(page);

    const result = await backfillLinkedPostQuotes({ dryRun: false });
    expect(result).toEqual({ candidates: 4, linking: 4, quotable: 4, written: 4 });
    for (const id of [page, www, object, card.id]) expect(await quoteOf(id)).toBe(target);

    const after = await readPost(page);
    expect(after?.type).toBe(PostType.QUOTE);
    expect(after?.content.variants?.[0]?.text).toBe(text);
    expect(after?.updatedAt).toEqual(before?.updatedAt);

    expect((await backfillLinkedPostQuotes({ dryRun: false })).written).toBe(0);
  });

  it('leaves what is not a quotable link to one of our posts', async () => {
    const original = await seedText('the original');
    const hidden = await seedText('hidden', { visibility: PostVisibility.PRIVATE });
    const left = [
      await seedText(`https://${HOST}/@alice`),
      await seedText(`https://example.com/p/${original}`),
      await seedText(link(hidden)),
      await seedText(link(original), { status: 'incomplete' }),
    ];
    const chosen = await seedText('chosen');
    const quoting = await seedText(link(original), { quoteOf: chosen });

    const result = await backfillLinkedPostQuotes({ dryRun: false });
    expect(result).toMatchObject({ linking: 1, quotable: 0, written: 0 });
    for (const id of left) expect(await quoteOf(id)).toBeNull();
    expect(await quoteOf(quoting)).toBe(chosen);
  });
});
