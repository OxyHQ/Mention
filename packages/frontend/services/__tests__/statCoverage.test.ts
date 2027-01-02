import type { FeedItem } from '@/components/Feed/feedRows';
import { coverageForStat } from '@/services/statCoverage';

function matches(id: string, text: string, extra = {}) {
  return coverageForStat('palestine', id)?.postFilter({ content: { text }, ...extra } as FeedItem);
}

describe('coverage for a statistic', () => {
  it.each([
    ['killed', 'Reported deaths in Gaza', 'Gaza: several injured'],
    [
      'children',
      'Gaza: the report includes children among those killed.',
      'Gaza: children out of school',
    ],
    ['children', 'Menores fallecidos en Gaza', 'Niños heridos en Gaza'],
    ['children', 'Infants morts a Gaza', 'Infants de Gaza'],
    ['children', 'استشهاد أطفال في غزة', 'غزة اليوم'],
    ['injured', 'Gaza: personas heridas', 'Gaza death toll'],
    ['displaced', 'Families sheltering in tents in Gaza', 'Gaza: families displaced'],
    ['food_insecurity', 'Food insecurity in Gaza', 'Food for sale in Gaza'],
    ['child_malnutrition', 'Gaza: desnutrición infantil', 'Malnutrition among adults in Gaza'],
  ])('%s matches %s but rejects %s', (id, yes, no) => {
    expect(matches(id, yes)).toBe(true);
    expect(matches(id, no)).toBe(false);
  });

  it.each([
    'A case elsewhere involving children killed',
    'Gaza: children lost access to school. Several workers were killed.',
    'A reading list https://example.org/gaza/children/killed',
    '@gaza news about children killed elsewhere',
    'Gaza children and the film Kill Bill',
    '#Gaza: Aid workers killed; child labour disrupts education.',
    '#Gaza: children at school. #WestBank: adults killed.',
    'New school in Gaza. Two children killed in a collision in Madrid.',
    'Children killed in a collision.\n#Breaking #Gaza',
    '',
  ])('does not infer relevance from %s', (text) => {
    expect(matches('children', text)).toBe(false);
  });

  it('never credits a quote, parent or repost to its wrapper', () => {
    const context = { content: { text: 'Children killed in Gaza' } };
    expect(matches('children', 'Unrelated', { quotedPost: context, originalPost: context })).toBe(
      false,
    );
    expect(matches('children', 'Children killed in Gaza', { repost: { originalPost: {} } })).toBe(
      false,
    );
  });

  it('fails closed for new or ambiguous contexts', () => {
    expect(coverageForStat('different', 'children')).toBeUndefined();
    expect(coverageForStat('palestine', 'constructor')).toBeUndefined();
  });
});
