import { statTrend, topicStatHref } from '../topicStatHref';

it('keeps the public trend in the path, including multi-word and non-Latin trends', () => {
  expect(topicStatHref('source', 'visits', 'Sample')).toBe('/t/sample/stats/visits');
  expect(topicStatHref('source', 'visits', 'New York')).toBe('/t/new%20york/stats/visits');
  expect(topicStatHref('source', 'visits', '東京')).toBe('/t/%E6%9D%B1%E4%BA%AC/stats/visits');
  expect(topicStatHref('source', 'visits')).toBe('/topic-context/source/visits');
});

it.each(['.', '..', 'a|top', 'hello?world', '/slash', '%2e', '\\', 'a'.repeat(201), '\uD800'])(
  'rejects malformed paths and descriptors (%s)',
  (term) => {
    expect(statTrend(term)).toBeUndefined();
    expect(topicStatHref(term, 'visits', 'example')).toBeNull();
    expect(topicStatHref('source', term, 'example')).toBeNull();
  },
);
