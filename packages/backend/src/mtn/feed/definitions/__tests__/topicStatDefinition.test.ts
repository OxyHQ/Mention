import { describe, expect, it } from 'bun:test';
import { isValidFeedDescriptor } from '@mention/shared-types';
import {
  exampleTopic,
  snapshotsOf,
} from '../../../../services/topicContext/__tests__/exampleTopic';
import { createTopicContext } from '../../../../services/topicContext/topicContext';
import { createTopicStatDefinitionLoader } from '../topicStatDefinition';

let enabled = true;
const resolved: Record<string, { id: string }> = { 'example-source': { id: 'oxy-1' } };
const requested: string[] = [];
const load = createTopicStatDefinitionLoader({
  context: createTopicContext({
    topics: [exampleTopic()],
    snapshots: snapshotsOf(null),
    enabled: () => enabled,
  }),
  resolveProfile: async (handle) => {
    requested.push(handle);
    return resolved[handle] ?? null;
  },
});

describe('the topic stat feed descriptor', () => {
  it('takes exactly a topic and a stat', () => {
    expect(isValidFeedDescriptor('topicstat|example-topic|example-stat')).toBe(true);
    expect(isValidFeedDescriptor('topicstat|example-topic')).toBe(false);
    expect(isValidFeedDescriptor('topicstat||example-stat')).toBe(false);
    expect(isValidFeedDescriptor('topicstat|a|b|c')).toBe(false);
  });
});

describe('loadTopicStatDefinition', () => {
  it('is a chronological feed of the readable accounts, with the keyword filter', async () => {
    const definition = await load('example-topic', 'example-stat');
    expect(definition?.mode).toBe('chronological');
    expect(definition?.signals).toEqual([]);
    expect(definition?.sources).toEqual([
      { module: 'accounts', enabled: true, params: { authorIds: ['oxy-1'] } },
    ]);
    expect(definition?.filters.map((filter) => filter.module)).toEqual([
      'noBoosts',
      'safety',
      'keywordAllowlist',
    ]);
  });

  it('never looks up an account on a platform it cannot read', async () => {
    requested.length = 0;
    await load('example-topic', 'example-stat');
    expect(requested).toEqual(['example-source']);
  });

  it('is not a feed for an unknown stat', async () => {
    expect(await load('example-topic', 'nope')).toBeNull();
    expect(await load(undefined, 'example-stat')).toBeNull();
  });

  it('is not a feed while the master switch is off', async () => {
    enabled = false;
    expect(await load('example-topic', 'example-stat')).toBeNull();
    enabled = true;
  });
});
