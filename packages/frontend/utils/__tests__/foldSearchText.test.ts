import { foldSearchText } from '../foldSearchText';

describe('foldSearchText', () => {
  it.each([
    ['accents and case', 'Facu DÍAZ', 'facu diaz'],
    ['already decomposed accents', 'Di\u0301az', 'diaz'],
    ['tildes and cedillas', 'España Façade', 'espana facade'],
    ['a dotted capital I', 'İstanbul', 'istanbul'],
    ['fullwidth letters', 'ＦＡＣＵ', 'facu'],
    ['mathematical letters, which have no lower case', '𝐅𝐚𝐜𝐮 𝔇𝔦𝔞𝔷', 'facu diaz'],
    ['Arabic vowel points', 'مُحَمَّد', 'محمد'],
  ])('folds %s', (_name, input, expected) => {
    expect(foldSearchText(input)).toBe(expected);
  });

  it.each([
    ['kana voicing marks', 'がぎぐ'],
    ['Hangul syllables', '한글'],
    ['Devanagari vowel signs', 'हिन्दी'],
  ])('keeps %s, composed', (_name, text) => {
    expect(foldSearchText(text)).toBe(text);
  });

  it('does not let a term match part of a composed character', () => {
    expect(foldSearchText('がっこう')).not.toContain(foldSearchText('か'));
    expect(foldSearchText('한글')).not.toContain(foldSearchText('하'));
  });
});
