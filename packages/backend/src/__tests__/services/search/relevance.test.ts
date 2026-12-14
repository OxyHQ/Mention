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

it('keeps visible plurals and culinary matches above incidental mentions in food searches', () => {
  const text = (text: string) => ({ content: { text } });
  const passing = text('The cables that carry data, power and food');
  const reply = { ...text('And we need food'), replyContext: {} };
  const foods = text('Four foods to freeze for winter');
  const article = { ...text('New post'), documents: [{ title: 'Foods that freeze well' }] };
  const menu = text('Some of my favorite Thai food');
  const partial = text('Seafood and drinks');
  expect(
    relevantSearchResults([reply, passing, partial, foods, menu, article], { textQuery: 'food' }),
  ).toEqual([article, menu, passing, foods, reply, partial]);
  const spanish = [text('Hace falta comida'), text('Un plato típico de comida casera')];
  expect(relevantSearchResults(spanish, { textQuery: 'comida' })).toEqual([spanish[1], spanish[0]]);
});

it('requires a separate signal before promoting a category and ignores link roundups', () => {
  const passing = { content: { text: 'A panel on science and the arts' } };
  const article = { content: { text: 'Today in science: a new telescope' } };
  const roundup = {
    content: { text: 'Read the links' },
    documents: [{ title: 'Science' }, { title: 'Sports' }],
  };
  expect(relevantSearchResults([roundup, passing, article], { textQuery: 'science' })).toEqual([
    article,
    passing,
    roundup,
  ]);
});
