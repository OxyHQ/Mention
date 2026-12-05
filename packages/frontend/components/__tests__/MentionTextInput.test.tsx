import { useState } from 'react';
import { Platform, TextInput } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { logger } from '@oxy.so/core/logger';
import MentionTextInput from '../MentionTextInput';
import { MentionSearchContext } from '@/context/MentionSearchContext';
import { reconcileMentionTextValue, type MentionTextValue } from '@/utils/mentions';
import {
  createMentionSearchCache,
  type MentionSearchCache,
  type MentionUser,
} from '@/utils/mentionSearch';

jest.mock('@oxy.so/bloom/theme', () => ({
  useTheme: () => ({
    colors: { textTertiary: '#999' },
  }),
}));

const mockOxySearch = jest.fn();
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: { id: 'viewer' },
    oxyServices: { users: { search: mockOxySearch } },
  }),
}));

interface MockPickerProps {
  users: MentionUser[];
  loading: boolean;
  activeIndex: number;
  onActiveIndexChange: (index: number) => void;
  onSelect: (user: MentionUser) => void;
}
let mockPickerProps: MockPickerProps | null = null;
jest.mock('../MentionPicker.bloom', () => {
  // `MentionPicker`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    __esModule: true,
    MentionPicker: (props: MockPickerProps) => {
      mockPickerProps = props;
      return null;
    },
  }))() as Record<string, unknown>;
  // Each mocked view is its own element type: the view a TS importer imports is what it finds
  // drawn (`findByType(X)`, `element.type === X`). Called by a view, it is that element; drawn
  // by React (the marker prop), it draws the mock, whose hooks run in that draw. A node the mock
  // gives (a mock that was a view already) is drawn as that node.
  const drawing = '__bloomMockDrawn';
  const asView = (c: unknown) => {
    if (
      !(
        typeof c === 'function' ||
        typeof c === 'string' ||
        (typeof c === 'object' && c !== null && '$$typeof' in c)
      )
    )
      return c;
    const component =
      typeof c !== 'function' ||
      Boolean((c as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent);
    const View = (props?: Record<string, unknown>): unknown => {
      // The language's core entry: the root's source pulls in every family (454 modules under
      // jest-expo, seconds on a cold cache); these three are the core's.
      const { Embed, isNode, toElement } = jest.requireActual<
        typeof import('@oxy.so/bloom-language/core')
      >('@oxy.so/bloom-language/core');
      const { createElement, isValidElement } = jest.requireActual<typeof import('react')>('react');
      const given: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props ?? {})) {
        // A node handed in a prop (the view's children) is the element the TS component took.
        if (k !== drawing)
          given[k] = isNode(v)
            ? toElement(v)
            : Array.isArray(v)
              ? v.map((x, i) => (isNode(x) ? toElement(x, i) : x))
              : v;
      }
      if (props?.[drawing] !== true)
        return Embed(createElement(View as never, { ...given, [drawing]: true }));
      if (component) return createElement(c as never, given);
      const out = (c as (props: object) => unknown)(given);
      return isValidElement(out) || out == null || typeof out === 'string'
        ? out
        : toElement(out as never);
    };
    return Object.assign(View, {
      displayName:
        (c as { displayName?: string; name?: string }).displayName ?? (c as { name?: string }).name,
    });
  };
  return { ...mod, MentionPicker: asView(mod.MentionPicker) };
});

const mockHashtags: { query: string | null; tags: { tag: string; count: number }[] } = {
  query: null,
  tags: [],
};
jest.mock('@/hooks/useHashtagSuggestions', () => ({
  useHashtagSuggestions: (query: string | null) => {
    mockHashtags.query = query;
    return query ? mockHashtags.tags : [];
  },
}));
let mockHashtagPick: ((tag: string) => void) | null = null;
jest.mock('../HashtagPicker.bloom', () => {
  // `HashtagPicker`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    HashtagPicker: ({ onSelect }: { onSelect: (tag: string) => void }) => {
      mockHashtagPick = onSelect;
      return null;
    },
  }))() as Record<string, unknown>;
  // Each mocked view is its own element type: the view a TS importer imports is what it finds
  // drawn (`findByType(X)`, `element.type === X`). Called by a view, it is that element; drawn
  // by React (the marker prop), it draws the mock, whose hooks run in that draw. A node the mock
  // gives (a mock that was a view already) is drawn as that node.
  const drawing = '__bloomMockDrawn';
  const asView = (c: unknown) => {
    if (
      !(
        typeof c === 'function' ||
        typeof c === 'string' ||
        (typeof c === 'object' && c !== null && '$$typeof' in c)
      )
    )
      return c;
    const component =
      typeof c !== 'function' ||
      Boolean((c as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent);
    const View = (props?: Record<string, unknown>): unknown => {
      // The language's core entry: the root's source pulls in every family (454 modules under
      // jest-expo, seconds on a cold cache); these three are the core's.
      const { Embed, isNode, toElement } = jest.requireActual<
        typeof import('@oxy.so/bloom-language/core')
      >('@oxy.so/bloom-language/core');
      const { createElement, isValidElement } = jest.requireActual<typeof import('react')>('react');
      const given: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props ?? {})) {
        // A node handed in a prop (the view's children) is the element the TS component took.
        if (k !== drawing)
          given[k] = isNode(v)
            ? toElement(v)
            : Array.isArray(v)
              ? v.map((x, i) => (isNode(x) ? toElement(x, i) : x))
              : v;
      }
      if (props?.[drawing] !== true)
        return Embed(createElement(View as never, { ...given, [drawing]: true }));
      if (component) return createElement(c as never, given);
      const out = (c as (props: object) => unknown)(given);
      return isValidElement(out) || out == null || typeof out === 'string'
        ? out
        : toElement(out as never);
    };
    return Object.assign(View, {
      displayName:
        (c as { displayName?: string; name?: string }).displayName ?? (c as { name?: string }).name,
    });
  };
  return { ...mod, HashtagPicker: asView(mod.HashtagPicker) };
});

const alice = {
  userId: 'alice-id',
  username: 'alice',
  displayName: 'Alice',
};
const aliceUser: MentionUser = { id: 'alice-id', username: 'alice', displayName: 'Alice' };
const aliciaUser: MentionUser = { id: 'alicia-id', username: 'alicia' };

let latestState: MentionTextValue;

function ControlledInput({ initial }: { initial?: MentionTextValue }) {
  const [state, setState] = useState<MentionTextValue>(
    initial ?? { text: 'Hello [mention:alice-id]', mentions: [alice] },
  );
  latestState = state;
  return (
    <MentionTextInput
      value={state.text}
      mentions={state.mentions}
      onValueChange={(next) => setState(reconcileMentionTextValue(next))}
    />
  );
}

const EMPTY: MentionTextValue = { text: '', mentions: [] };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderInSession(cache: MentionSearchCache, initial: MentionTextValue = EMPTY) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <MentionSearchContext.Provider value={cache}>
        <ControlledInput initial={initial} />
      </MentionSearchContext.Provider>,
    );
  });
  return renderer;
}

function type(renderer: TestRenderer.ReactTestRenderer, text: string) {
  act(() => {
    renderer.root.findByType(TextInput).props.onChangeText(text);
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeAll(() => {
  (
    globalThis as typeof globalThis & {
      IS_REACT_ACT_ENVIRONMENT?: boolean;
    }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  mockOxySearch.mockReset();
  mockPickerProps = null;
});

describe('MentionTextInput controlled mention state', () => {
  it('cannot resurrect a deleted mention from stale child metadata', () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(<ControlledInput />);
    });

    let input = renderer.root.findByType(TextInput);
    expect(input.props.value).toBe('Hello @alice');

    act(() => {
      input.props.onChangeText('Hello');
    });
    expect(latestState).toEqual({ text: 'Hello', mentions: [] });

    input = renderer.root.findByType(TextInput);
    act(() => {
      input.props.onChangeText('Hello @alice');
    });
    expect(latestState).toEqual({
      text: 'Hello @alice',
      mentions: [],
    });
    expect(mockOxySearch).not.toHaveBeenCalled();
  });
});

describe('MentionTextInput typed handles', () => {
  it('selects the exact match the picker already found as soon as a space follows', async () => {
    const fetchUsers = jest.fn(async () => [aliciaUser, aliceUser]);
    const cache = createMentionSearchCache(fetchUsers);
    // What the picker did while the author typed `@alice`.
    await cache.search('alice');

    const renderer = renderInSession(cache);
    type(renderer, 'Hi @Alice ');

    expect(latestState).toEqual({ text: 'Hi [mention:alice-id] ', mentions: [alice] });
    expect(renderer.root.findByType(TextInput).props.value).toBe('Hi @alice ');
    expect(fetchUsers).toHaveBeenCalledTimes(1);
  });

  it('looks a completed handle up once, and applies it to what the author has typed since', async () => {
    const request = deferred<MentionUser[]>();
    const fetchUsers = jest.fn(() => request.promise);
    const renderer = renderInSession(createMentionSearchCache(fetchUsers));

    type(renderer, 'Hi @alice ');
    type(renderer, 'Hi @alice t');
    type(renderer, 'Hi @alice to');
    expect(fetchUsers).toHaveBeenCalledTimes(1);
    expect(fetchUsers).toHaveBeenCalledWith('alice');
    expect(latestState).toEqual({ text: 'Hi @alice to', mentions: [] });

    request.resolve([aliceUser]);
    await flush();

    expect(latestState).toEqual({ text: 'Hi [mention:alice-id] to', mentions: [alice] });
    expect(renderer.root.findByType(TextInput).props.value).toBe('Hi @alice to');
  });

  it('leaves the text alone when no account matches exactly, and does not ask again', async () => {
    const fetchUsers = jest.fn(async () => [aliciaUser]);
    const renderer = renderInSession(createMentionSearchCache(fetchUsers));

    type(renderer, 'Hi @alice ');
    await flush();
    type(renderer, 'Hi @alice and');
    await flush();

    expect(latestState).toEqual({ text: 'Hi @alice and', mentions: [] });
    expect(fetchUsers).toHaveBeenCalledTimes(1);
  });

  it('leaves handles inside URLs and emails, and federated handles, untouched', async () => {
    const fetchUsers = jest.fn(async () => [aliceUser]);
    const renderer = renderInSession(createMentionSearchCache(fetchUsers));

    const text = 'see https://x.com/@alice and bob@alice.com or @alice@example.com ';
    type(renderer, text);
    await flush();

    expect(latestState).toEqual({ text, mentions: [] });
    expect(fetchUsers).not.toHaveBeenCalled();
  });

  it("offers the session cache's results for the handle being typed", async () => {
    const fetchUsers = jest.fn(async () => [aliceUser, aliciaUser]);
    const cache = createMentionSearchCache(fetchUsers);
    await cache.search('al');
    const renderer = renderInSession(cache);

    act(() => {
      renderer.root.findByType(TextInput).props.onSelectionChange({
        nativeEvent: { selection: { start: 6, end: 6 } },
      });
    });
    type(renderer, 'Hi @al');

    expect(mockPickerProps?.users).toEqual([aliceUser, aliciaUser]);
    expect(mockPickerProps?.loading).toBe(false);
    expect(mockPickerProps?.activeIndex).toBe(0);
    expect(fetchUsers).toHaveBeenCalledTimes(1);
  });

  describe('the picker keyboard, on web', () => {
    const originalOS = Platform.OS;
    const globals = globalThis as { HTMLElement?: unknown };
    beforeEach(() => {
      Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
      // The web auto-grow reads the DOM node behind the field; this environment
      // renders native, so there is none to find.
      globals.HTMLElement = class {};
    });
    afterEach(() => {
      Object.defineProperty(Platform, 'OS', { value: originalOS, configurable: true });
      delete globals.HTMLElement;
    });

    async function openPicker() {
      const cache = createMentionSearchCache(jest.fn(async () => [aliceUser, aliciaUser]));
      await cache.search('al');
      const renderer = renderInSession(cache);
      act(() => {
        renderer.root.findByType(TextInput).props.onSelectionChange({
          nativeEvent: { selection: { start: 6, end: 6 } },
        });
      });
      type(renderer, 'Hi @al');
      return renderer;
    }

    function press(renderer: TestRenderer.ReactTestRenderer, key: string) {
      const preventDefault = jest.fn();
      act(() => {
        renderer.root
          .findByType(TextInput)
          .props.onKeyPress({ nativeEvent: { key }, preventDefault });
      });
      return preventDefault;
    }

    it('moves the highlight with the arrows, wrapping, and Enter takes it', async () => {
      const renderer = await openPicker();
      const setNativeProps = jest.spyOn(
        renderer.root.findByType(TextInput).instance,
        'setNativeProps',
      );

      expect(press(renderer, 'ArrowDown')).toHaveBeenCalled();
      expect(mockPickerProps?.activeIndex).toBe(1);
      press(renderer, 'ArrowDown');
      expect(mockPickerProps?.activeIndex).toBe(0);
      press(renderer, 'ArrowUp');
      expect(mockPickerProps?.activeIndex).toBe(1);

      expect(press(renderer, 'Enter')).toHaveBeenCalled();
      expect(latestState).toEqual({
        text: 'Hi [mention:alicia-id] ',
        mentions: [{ userId: 'alicia-id', username: 'alicia', displayName: 'alicia' }],
      });
      // The caret lands after the mention and its space, once the field holds the new text.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(setNativeProps).toHaveBeenLastCalledWith({ selection: { start: 11, end: 11 } });
    });

    it('closes the list on Escape and leaves every key to the field when no list is open', async () => {
      const renderer = await openPicker();
      expect(press(renderer, 'Escape')).toHaveBeenCalled();
      expect(press(renderer, 'Enter')).not.toHaveBeenCalled();
      expect(latestState).toEqual({ text: 'Hi @al', mentions: [] });
    });
  });

  it('leaves Enter to the field on native, where return cannot be prevented', async () => {
    const cache = createMentionSearchCache(jest.fn(async () => [aliceUser]));
    await cache.search('al');
    const renderer = renderInSession(cache);
    act(() => {
      renderer.root.findByType(TextInput).props.onSelectionChange({
        nativeEvent: { selection: { start: 6, end: 6 } },
      });
    });
    type(renderer, 'Hi @al');
    const preventDefault = jest.fn();
    act(() => {
      renderer.root
        .findByType(TextInput)
        .props.onKeyPress({ nativeEvent: { key: 'Enter' }, preventDefault });
    });
    expect(preventDefault).not.toHaveBeenCalled();
    expect(latestState).toEqual({ text: 'Hi @al', mentions: [] });
  });

  it('searches Oxy itself outside a composer session', async () => {
    mockOxySearch.mockResolvedValue({
      data: [{ id: 'alice-id', username: 'alice', name: { displayName: 'Alice' } }],
    });
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(<ControlledInput initial={EMPTY} />);
    });

    type(renderer, '@alice, hi');
    await flush();

    expect(mockOxySearch).toHaveBeenCalledWith('alice', { limit: 10 });
    expect(latestState).toEqual({ text: '[mention:alice-id], hi', mentions: [alice] });
  });

  it('drops a lookup that fails or outlives the input', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const failing = deferred<MentionUser[]>();
    const renderer = renderInSession(createMentionSearchCache(() => failing.promise));
    type(renderer, 'Hi @alice ');
    failing.reject(new Error('offline'));
    await flush();
    expect(latestState).toEqual({ text: 'Hi @alice ', mentions: [] });
    expect(warn).toHaveBeenCalledWith(
      'Typed mention lookup failed',
      expect.objectContaining({ handle: 'alice' }),
    );

    const late = deferred<MentionUser[]>();
    const onValueChange = jest.fn();
    let other!: TestRenderer.ReactTestRenderer;
    act(() => {
      other = TestRenderer.create(
        <MentionSearchContext.Provider value={createMentionSearchCache(() => late.promise)}>
          <MentionTextInput value="" mentions={[]} onValueChange={onValueChange} />
        </MentionSearchContext.Provider>,
      );
    });
    act(() => {
      other.root.findByType(TextInput).props.onChangeText('Hi @alice ');
    });
    expect(onValueChange).toHaveBeenCalledTimes(1);
    act(() => other.unmount());
    late.resolve([aliceUser]);
    await flush();
    expect(onValueChange).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe('MentionTextInput hashtags', () => {
  const select = (renderer: TestRenderer.ReactTestRenderer, cursor: number) => {
    act(() => {
      renderer.root
        .findByType(TextInput)
        .props.onSelectionChange({ nativeEvent: { selection: { start: cursor, end: cursor } } });
    });
  };

  beforeEach(() => {
    mockHashtags.tags = [{ tag: 'barcelona', count: 4 }];
    mockHashtags.query = null;
    mockHashtagPick = null;
  });
  afterEach(() => {
    mockHashtags.tags = [];
  });

  it('completes the hashtag being typed and keeps the mentions', () => {
    const renderer = renderInSession(
      createMentionSearchCache(async () => []),
      {
        text: 'Hello [mention:alice-id] ',
        mentions: [alice],
      },
    );
    type(renderer, 'Hello @alice #bar');
    select(renderer, 'Hello @alice #bar'.length);
    expect(mockHashtags.query).toBe('bar');

    act(() => mockHashtagPick!('barcelona'));
    expect(latestState).toEqual({
      text: 'Hello [mention:alice-id] #barcelona ',
      mentions: [alice],
    });
    expect(mockHashtags.query).toBeNull();
    act(() => renderer.unmount());
  });

  it('offers nothing for text the author only moves the cursor through', () => {
    const renderer = renderInSession(
      createMentionSearchCache(async () => []),
      {
        text: '#old news',
        mentions: [],
      },
    );
    select(renderer, 4);
    expect(mockHashtags.query).toBeNull();
    act(() => renderer.unmount());
  });

  it('takes the highlighted tag with Enter on web, and closes with Escape', () => {
    const platform = Platform.OS;
    Platform.OS = 'web';
    // The web field grows itself against the DOM, which this runtime has none of.
    const element = globalThis.HTMLElement;
    Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: class {} });
    mockHashtags.tags = [
      { tag: 'barcelona', count: 4 },
      { tag: 'barri', count: 1 },
    ];
    const renderer = renderInSession(createMentionSearchCache(async () => []));
    const press = (key: string) =>
      act(() => {
        renderer.root
          .findByType(TextInput)
          .props.onKeyPress({ nativeEvent: { key }, preventDefault: () => {} });
      });
    type(renderer, '#bar');
    select(renderer, 4);
    press('ArrowDown');
    press('Enter');
    expect(latestState.text).toBe('#barri ');

    type(renderer, '#barri #ba');
    select(renderer, 10);
    press('Escape');
    expect(mockHashtags.query).toBeNull();
    Platform.OS = platform;
    act(() => renderer.unmount());
    Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: element });
  });
});
