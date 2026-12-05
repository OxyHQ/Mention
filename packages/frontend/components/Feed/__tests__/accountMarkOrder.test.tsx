import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';
import { toElement } from '@oxy.so/bloom-language';
import { NameLine } from '@/Sources/FeedIsland/FeedRow.bloom';
import { PostNameLine } from '@/Sources/MentionPost/PostItem.bloom';

// A post's account mark (the fediverse mark of a remote account, a channel's megaphone) is
// UserName's AccountBadge: in the name row, right after the name and BEFORE the handle, at the
// name's size (15) in the name's ink, not the handle's muted one. Both Bloom name lines draw it so:
// PostItem's (MentionPost) and the native feed's (FeedIsland's FeedRow).

const mounted: TestRenderer.ReactTestRenderer[] = [];
afterEach(() => {
  act(() => {
    for (const tree of mounted.splice(0)) tree.unmount();
  });
});

type Piece = { text: string } | { icon: string; size: unknown; fill: unknown };

/** The line's words and marks in reading order; a mark is an icon component (Ri…). */
function pieces(element: Parameters<typeof TestRenderer.create>[0]): Piece[] {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  mounted.push(tree);
  const out: Piece[] = [];
  const walk = (n: ReactTestInstance) => {
    const type = n.type as { displayName?: string; name?: string } | string;
    const name = typeof type === 'string' ? type : (type.displayName ?? type.name ?? '');
    if (/^Ri[A-Z]/.test(name)) {
      out.push({ icon: name, size: n.props.width, fill: n.props.fill });
      return;
    }
    for (const c of n.children) {
      if (typeof c === 'string') out.push({ text: c });
      else walk(c);
    }
  };
  walk(tree.root);
  return out;
}

/** The handle's ink: the muted color the mark must not take. */
function handleColor(element: Parameters<typeof TestRenderer.create>[0]): unknown {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  mounted.push(tree);
  const handle = tree.root.findAll(
    (n) =>
      (n.type as unknown) === 'Text' &&
      n.children.some((c) => typeof c === 'string' && c.includes('@')),
  );
  return handle[0]?.props.style?.color;
}

type Who = { id: string; name: string; handle: string; isFederated?: boolean; isChannel?: boolean };

const remote = { id: 'u1', name: 'Fed Person', handle: 'fed@remote.example', isFederated: true };
const channel = { id: 'u2', name: 'News Desk', handle: 'news', isChannel: true };
const local = { id: 'u3', name: 'Local Person', handle: 'local' };

describe('FeedIsland NameLine', () => {
  const line = (a: Who) =>
    toElement(
      NameLine({
        author: { trustLevel: 0, isFederated: false, isChannel: false, ...a },
        time: '5m',
      }),
    );

  test.each([
    ['a remote account', remote, 'RiFediverseLine'],
    ['a channel', channel, 'RiMegaphoneLine'],
  ])('%s: the mark follows the name, before the handle, at 15', (_, author, icon) => {
    const got = pieces(line(author));
    expect(got.map((p) => ('text' in p ? p.text.trim() : p.icon))).toEqual([
      author.name,
      icon,
      `@${author.handle}`,
      '· 5m',
    ]);
    const mark = got[1] as { size: unknown; fill: unknown };
    expect(mark.size).toBe(15);
    expect(mark.fill).toBeTruthy();
    expect(mark.fill).not.toEqual(handleColor(line(author)));
  });

  test('a local account: no mark', () => {
    expect(pieces(line(local)).some((p) => 'icon' in p)).toBe(false);
  });
});

describe('MentionPost PostNameLine', () => {
  const author = (a: Who) => ({
    isFederated: false,
    isChannel: false,
    ...a,
    user: { id: a.id, username: a.handle },
  });
  const line = (a: typeof remote | typeof channel, detail: boolean) =>
    toElement(PostNameLine({ author: author(a), time: '5m', detail }));

  test.each([
    ['a remote account', remote, 'RiFediverseLine'],
    ['a channel', channel, 'RiMegaphoneLine'],
  ])('%s, feed row: the mark follows the name, before the handle, at 15', (_, a, icon) => {
    const got = pieces(line(a, false));
    expect(got.map((p) => ('text' in p ? p.text.trim() : p.icon))).toEqual([
      a.name,
      icon,
      `@${a.handle}`,
      '· 5m',
    ]);
    const mark = got[1] as { size: unknown; fill: unknown };
    expect(mark.size).toBe(15);
    expect(mark.fill).not.toEqual(handleColor(line(a, false)));
  });

  test.each([
    ['a remote account', remote, 'RiFediverseLine'],
    ['a channel', channel, 'RiMegaphoneLine'],
  ])('%s, Post detail: the mark on the name line at 15, the handle under it', (_, a, icon) => {
    const got = pieces(line(a, true));
    expect(got.map((p) => ('text' in p ? p.text.trim() : p.icon))).toEqual([
      a.name,
      icon,
      `@${a.handle}`,
    ]);
    const mark = got[1] as { size: unknown; fill: unknown };
    expect(mark.size).toBe(15);
    expect(mark.fill).not.toEqual(handleColor(line(a, true)));
  });
});
