import { describe, expect, it } from 'bun:test';
import { postSearchTextQuery } from '../cashtagSearch';

describe('postSearchTextQuery', () => {
  it('searches every alias of a cashtag, in one query, whichever alias was typed', () => {
    for (const typed of ['$FAIR', '$fair', '⊜FAIR', '#FAIR', '#FairCoin', 'FairCoin', 'faircoin']) {
      expect(postSearchTextQuery(typed)).toBe('fair or faircoin');
    }
  });

  it('leaves any other query as typed, a bare ticker word and a longer query included', () => {
    expect(postSearchTextQuery('FAIR')).toBe('FAIR');
    expect(postSearchTextQuery('$FAIR price')).toBe('$FAIR price');
    expect(postSearchTextQuery('$AAPL')).toBe('$AAPL');
  });
});
