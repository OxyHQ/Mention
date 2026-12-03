import { getNormalizedUserHandle } from '@oxy.so/core';
import { toOpenableUrl, trimUrlTrailingPunctuation } from '@mention/shared-types/textEntities';

import { parseInlineMarkdown, truncateInlineMarkdown } from '@oxy.so/bloom/markdown/inline';

import { linkRunsCut, linkifyRuns } from '@/Sources/MentionCore/Linkify.bloom';
import { scanLinkifyEntities } from '../linkifyPattern';

// MentionCore's TS-free Linkify (a bio and a post body on Android) must cut a text into the same runs
// LinkifiedText draws on the web: the same words pressable, each opening the same place.
type Run = { text: string; kind: string; href: string };

/** The runs `components/common/LinkifiedText.tsx` draws for `text`, as LinkRun values. */
function tsRuns(text: string): Run[] {
  const out: Run[] = [];
  const plain = (t: string) => {
    if (t) out.push({ text: t, kind: '', href: '' });
  };
  let last = 0;
  for (const e of scanLinkifyEntities(text)) {
    plain(text.slice(last, e.start));
    last = e.end;
    if (e.kind === 'mentionDisplay') {
      const source = /^https?:\/\//i.test(e.value);
      const handle = source
        ? undefined
        : (getNormalizedUserHandle({ username: e.value }) ?? undefined);
      const href = source
        ? `/mention?uri=${encodeURIComponent(e.value)}`
        : handle
          ? `/@${handle}`
          : '';
      out.push({ text: String(e.label ?? e.raw), kind: href ? 'route' : '', href });
    } else if (e.kind === 'federatedHandle') {
      out.push({ text: e.raw, kind: 'route', href: `/@${e.value}` });
    } else if (e.kind === 'url') {
      const { url, trailing } = trimUrlTrailingPunctuation(e.value);
      out.push({ text: url, kind: 'url', href: toOpenableUrl(url) });
      plain(trailing);
    } else if (e.kind === 'hashtag') {
      out.push({ text: e.raw, kind: 'route', href: `/hashtag/${encodeURIComponent(e.value)}` });
    } else if (e.kind === 'cashtag') {
      out.push({
        text: e.raw,
        kind: 'route',
        href: `/search/${encodeURIComponent(`$${e.value}`)}`,
      });
    }
  }
  plain(text.slice(last));
  return merged(out);
}

/** Adjacent plain runs as one: either side may split prose without drawing it differently. */
function merged(runs: Run[]): Run[] {
  const out: Run[] = [];
  for (const r of runs) {
    const prev = out[out.length - 1];
    if (prev && prev.kind === '' && r.kind === '') prev.text += r.text;
    else out.push({ ...r });
  }
  return out;
}

const INPUTS: string[] = [
  '',
  'plain words only',
  'hello @alice',
  'hello @alice.',
  'hi @alice@mastodon.social!',
  '(@bob@example.com)',
  'email me at me@example.com',
  'see https://example.com/a?b=1.',
  'see http://example.com, then more',
  'www.example.com/path',
  'visit example.com today',
  'https://mention.earth/@alice',
  'https://mention.org/@alice.',
  '#bloom and #Bloom2026',
  'a#b is not a tag',
  '#café #日本語',
  '#100',
  '$AAPL is up, $5 is not',
  '$tsla',
  '[@Alice](alice) said hi',
  '[@Remote](https://example.social/users/r) wrote',
  'line one\n@carol@x.y line two',
  'trailing https://example.com/x).',
  "quote 'https://example.com/q'",
  'two links https://a.com https://b.com',
  'unicode @ñandú@host.es',
  'ends with #',
  '@',
  'https://',
  // m36 round 2: cases the rewrite was not tuned on.
  'Check https://example.com/path_(with)_parens and more',
  'url https://example.com/a,b,c.',
  'https://EXAMPLE.com/Upper',
  'HTTP://shout.example.com',
  'www.',
  'go to www.example.com.',
  'mixed #tag1,#tag2 and #tag_3!',
  '#_underscore #a-b',
  'tag at end #end.',
  'emoji #🚀 and #ok🚀',
  '$BRK.A and $BRK.B, $TOOLONGX',
  '($AAPL)',
  'x$AAPL y',
  '@alice@host @bob@host.co.uk.',
  '@alice@host- @x@y.z-',
  'mail@me@example.com',
  '[@Name With Spaces](carol)',
  '[@](dave)',
  '[@Eve](eve@other.social)',
  'https://mention.earth/ap/users/frank',
  'https://www.mention.org/@gina?x=1',
  'https://mention.earth/@hal/posts/1',
  'https://notmention.earth/@ivy',
  'tab\thttps://example.com\tend',
  'https://example.com/ü/ñ',
  '#Ünïcödé and #ñ',
  'combining é #café',
  '##double #',
  'https://example.com/#anchor #tag',
  '(https://example.com/a)',
  '[link](https://example.com)',
];

describe('MentionCore linkifyRuns', () => {
  it.each(INPUTS.map((text) => [JSON.stringify(text), text]))(
    '%s cuts as LinkifiedText',
    (_, text) => {
      const bloom = merged(
        (linkifyRuns(text) as Array<{ text: string; kind?: string; href?: string }>).map((r) => ({
          text: r.text,
          kind: r.kind ?? '',
          href: r.href ?? '',
        })),
      );
      expect(bloom).toEqual(tsRuns(text));
    },
  );

  // A post's body (PostContentText): inline markdown reads `[@Label](target)` as a link whose text
  // is `@Label`, so the mention keeps its `@` there; the place it opens is LinkifiedText's.
  it.each(INPUTS.map((text) => [JSON.stringify(text), text]))(
    '%s cuts as a post body',
    (_, text) => {
      const post = (
        linkifyRuns(text, true) as Array<{ text: string; kind?: string; href?: string }>
      ).map((r) => ({ text: r.text, kind: r.kind ?? '', href: r.href ?? '' }));
      const expected = tsRuns(text).map((r) =>
        r.kind === 'route' && !/^[@#$]/.test(r.text) ? { ...r, text: `@${r.text}` } : r,
      );
      expect(merged(post)).toEqual(expected);
    },
  );

  // A post's preview (PostContentText): truncateInlineMarkdown keeps 280 visible characters of the
  // parsed body, so a mention cut at the limit is never left as raw `[@…` markup.
  const visible = (nodes: unknown[]): string =>
    (nodes as Array<{ type: string; value?: string; children?: unknown[] }>)
      .map((n) => (n.type === 'break' ? '\n' : (n.value ?? visible(n.children ?? []))))
      .join('');
  const body =
    'Found a bug? Mention [@Oxy](oxy) in a post. Each app answers too: [@Mention](mention), [@Clarity](clarity), [@Homiio](homiio).';
  it.each([10, 30, 70, 75, 80, 100, 200])('cuts a post body at %d visible characters', (limit) => {
    const cut = linkRunsCut(linkifyRuns(body, true), limit);
    const ts = truncateInlineMarkdown(parseInlineMarkdown(body), limit);
    expect(cut != null).toBe(ts.isTruncated);
    const text = (cut ?? linkifyRuns(body, true)).map((r) => r.text).join('');
    if (ts.isTruncated) expect(text).toBe(visible(ts.nodes));
    expect(text).not.toContain('[@');
  });
});
