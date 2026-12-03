import AsyncStorage from '@react-native-async-storage/async-storage';
import { dismissTopicContext, isTopicContextDismissed } from '../topicContextDismissals';

jest.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItem: async (key: string) => store.get(key) ?? null,
      setItem: async (key: string, value: string) => void store.set(key, value),
      removeItem: async (key: string) => void store.delete(key),
      clear: async () => store.clear(),
    },
  };
});

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('topic context dismissals', () => {
  it('starts with nothing dismissed', async () => {
    expect(await isTopicContextDismissed(undefined, 'example-topic', 'v1')).toBe(false);
  });

  it('remembers a dismissal of one topic version, signed out', async () => {
    await dismissTopicContext(undefined, 'example-topic', 'v1');
    expect(await isTopicContextDismissed(undefined, 'example-topic', 'v1')).toBe(true);
    expect(await isTopicContextDismissed(undefined, 'other-topic', 'v1')).toBe(false);
  });

  it('shows the notice again when its content version changes', async () => {
    await dismissTopicContext(undefined, 'example-topic', 'v1');
    expect(await isTopicContextDismissed(undefined, 'example-topic', 'v2')).toBe(false);
  });

  it('keeps one entry per topic, and every topic dismissed independently', async () => {
    await dismissTopicContext(undefined, 'example-topic', 'v1');
    await dismissTopicContext(undefined, 'other-topic', 'v7');
    await dismissTopicContext(undefined, 'example-topic', 'v2');
    expect(await isTopicContextDismissed(undefined, 'example-topic', 'v1')).toBe(false);
    expect(await isTopicContextDismissed(undefined, 'example-topic', 'v2')).toBe(true);
    expect(await isTopicContextDismissed(undefined, 'other-topic', 'v7')).toBe(true);
  });

  it('keeps one viewer’s dismissal from another’s', async () => {
    await dismissTopicContext('viewer-a', 'example-topic', 'v1');
    expect(await isTopicContextDismissed('viewer-a', 'example-topic', 'v1')).toBe(true);
    expect(await isTopicContextDismissed('viewer-b', 'example-topic', 'v1')).toBe(false);
    expect(await isTopicContextDismissed(undefined, 'example-topic', 'v1')).toBe(false);
  });
});
