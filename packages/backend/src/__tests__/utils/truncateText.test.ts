import { describe, expect, it } from 'bun:test';
import { truncateText } from '../../utils/truncateText';

describe('truncateText', () => {
  it('leaves a text within the limit alone', () => {
    expect(truncateText('abc', 3)).toBe('abc');
  });

  it('cuts a longer text at the limit', () => {
    expect(truncateText('abcd', 3)).toBe('abc');
  });

  it('never ends on half of a surrogate pair', () => {
    expect(truncateText('ab\u{1F600}', 3)).toBe('ab');
    expect(truncateText('ab\u{1F600}c', 4)).toBe('ab\u{1F600}');
  });
});
