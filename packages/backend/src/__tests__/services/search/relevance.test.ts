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

it('rotates equally relevant authors and defers cross-network copies without dropping a result', () => {
  const post = (id: string, text: string) => ({ user: { id }, content: { text } });
  const a = post('a', 'Traditional Thai food from the old city https://first.example/page');
  const copy = post('b', 'Traditional Thai food from the old city https://second.example/post');
  const b = post('a', 'Japanese food market today');
  const c = post('a', 'Italian food served in Rome');
  const d = post('c', 'My favourite street food');
  const aside = post('d', 'A little food for thought');
  expect(relevantSearchResults([aside, a, copy, b, c, d], { textQuery: 'food' })).toEqual([
    a,
    b,
    d,
    c,
    aside,
    copy,
  ]);
});

it('does not boost broken imports or confuse a specific phrase with browsing the broad subject', () => {
  const broken = { content: { text: 'object Object new telescope for science' } };
  const book = {
    content: { text: 'The science fiction I read' },
    documents: [{ title: 'Science fiction' }],
  };
  const space = { content: { text: 'An update from science: a new telescope' } };
  expect(relevantSearchResults([broken, book, space], { textQuery: 'science' })).toEqual([
    space,
    book,
    broken,
  ]);
  const bank = { content: { text: 'Community food bank' } };
  const article = { content: { text: 'A guide to cooking' } };
  expect(relevantSearchResults([article, bank], { textQuery: 'food bank' })).toEqual([
    bank,
    article,
  ]);
});

it('defers a cross-post even when the collection footer and host differ', () => {
  const post = (text: string) => ({ content: { text } });
  const body =
    'This Thai food recipe combines fresh ginger, garlic and red peppers for a delicious curry.';
  const lunch = post(body + ' https://example.com/a Posted into Lunch Ideas');
  const dinner = post(body + ' https://elsewhere.com/b Posted into Dinner Ideas');
  const guide = post('A guide to the street food market');
  expect(relevantSearchResults([lunch, dinner, guide], { textQuery: 'food' })).toEqual([
    lunch,
    guide,
    dinner,
  ]);
});

it('only curates broad subject previews, leaving paged, quoted and targeted searches intact', () => {
  const text = (text: string) => ({ content: { text } });
  const a = text(
    'Japanese food made with ginger, black garlic, and freshly prepared rice. https://a.example',
  );
  const copy = text(
    'Japanese food made with ginger, black garlic, and freshly prepared rice. https://b.example',
  );
  const items = [
    text('Out of food and medicine'),
    text('food for thought'),
    text('https://food.example'),
    a,
    copy,
  ];
  expect(relevantSearchResults(items, { textQuery: 'food' }, 'preview')).toEqual([a]);
  expect(relevantSearchResults(items, { textQuery: 'food' })).toHaveLength(items.length);
  expect(relevantSearchResults(items, { textQuery: 'food', from: 'friend' }, 'preview')).toEqual(
    items,
  );
  expect(relevantSearchResults(items, { textQuery: '"food"' }, 'preview')).toEqual(items);
  expect(relevantSearchResults([items[0]], { textQuery: 'food' }, 'preview')).toEqual([]);
});

it('keeps Spanish recipes and science stories ahead of conversational replies', () => {
  const event = { content: { text: 'Comida de traje y silla en el encuentro' } };
  const recipe = { content: { text: 'Probando comida peruana con un postre casero' } };
  expect(relevantSearchResults([event, recipe], { textQuery: 'comida' }, 'preview')).toEqual([
    recipe,
  ]);
  const reply = { content: { text: 'And science uses the telescope' }, replyContext: {} };
  const report = { content: { text: 'New telescope for science this year' } };
  expect(relevantSearchResults([reply, report], { textQuery: 'science' })).toEqual([report, reply]);
});
