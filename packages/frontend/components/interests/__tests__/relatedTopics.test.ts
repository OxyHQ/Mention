import { topicFollowUri, topicSlugFromFollowUri } from '@/services/followGraph';
import { mergeRelatedTopics } from '../relatedTopics';

const related = (slug: string, score: number) => ({
  topic: { _id: slug, name: slug, slug, displayName: slug, type: 'topic' as const },
  score,
  cooccurrence: 5,
});

describe('mergeRelatedTopics', () => {
  it('adds the scores of a topic related to several choices, and sorts strongest first', () => {
    const merged = mergeRelatedTopics(
      [[related('google', 0.3), related('twitter', 0.2)], [related('twitter', 0.25)]],
      new Set(),
      10,
    );
    expect(merged.map((t) => t.slug)).toEqual(['twitter', 'google']);
  });

  it('never offers what is chosen or already shown, and caps the list', () => {
    const merged = mergeRelatedTopics(
      [[related('tech', 0.9), related('a', 0.5), related('b', 0.4), related('c', 0.3)]],
      new Set(['tech']),
      2,
    );
    expect(merged.map((t) => t.slug)).toEqual(['a', 'b']);
  });

  it('does not depend on the order the answers arrive in', () => {
    const a = [related('x', 0.2), related('y', 0.2)];
    const b = [related('y', 0.1)];
    expect(mergeRelatedTopics([a, b], new Set(), 5)).toEqual(
      mergeRelatedTopics([b, a], new Set(), 5),
    );
  });
});

describe('topicSlugFromFollowUri', () => {
  it('is the inverse of topicFollowUri and refuses other URIs', () => {
    expect(topicSlugFromFollowUri(topicFollowUri('Machine Learning'))).toBe('machine learning');
    expect(topicSlugFromFollowUri('https://oxy.so/users/nate')).toBeNull();
    expect(topicSlugFromFollowUri('https://oxy.so/topics/a/b')).toBeNull();
    expect(topicSlugFromFollowUri('https://oxy.so/topics/')).toBeNull();
  });
});
