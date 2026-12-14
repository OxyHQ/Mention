import { expect, it } from 'vitest';
import { relevantSearchResults } from '../../../services/search/relevance';

it('prefers subject evidence to passing mentions, links and repeated words', () => {
  const post = (text: string, hashtags: string[] = []) => ({
    content: { text },
    metadata: { hashtags },
  });
  const link = post('Look at https://example.org/food');
  const mention = post('I need food and meds');
  const recipe = post('My favourite Thai street food recipe');
  const tagged = post('Pasta made by hand #Food', ['Food']);
  const list = [link, mention, recipe, tagged];
  expect(relevantSearchResults(list, { textQuery: 'food' })).toEqual([
    tagged,
    recipe,
    mention,
    link,
  ]);
  for (const intent of [
    { textQuery: 'food', from: 'writer' },
    { textQuery: '"food"' },
    { textQuery: 'food OR recipes' },
    { textQuery: '$FOOD' },
  ]) {
    expect(relevantSearchResults(list, intent)).toEqual(list);
  }
});

it('matches a Spanish topic and keeps the original order of equally strong matches', () => {
  const results = [
    'https://example.org/cocina',
    'Nueva receta de cocina casera',
    'Cocina en el restaurante',
  ].map((text) => ({ content: { text } }));
  expect(relevantSearchResults(results, { textQuery: 'Cocina' })).toEqual([
    results[1],
    results[2],
    results[0],
  ]);
});
