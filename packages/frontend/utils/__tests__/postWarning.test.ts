import { isMediaConcealed, isPostWarned, postContentWarning } from '../postWarning';

describe('whether a post’s media may be drawn uncovered', () => {
  it('is warned by the sensitive flag OR a written content warning', () => {
    expect(isPostWarned(null)).toBe(false);
    expect(isPostWarned({})).toBe(false);
    expect(isPostWarned({ metadata: { isSensitive: false, spoilerText: '   ' } })).toBe(false);
    expect(isPostWarned({ metadata: { isSensitive: true } })).toBe(true);
    // The warning alone, with no flag, which is how a federated post can arrive.
    expect(isPostWarned({ metadata: { isSensitive: false, spoilerText: 'injury' } })).toBe(true);
    expect(postContentWarning({ metadata: { spoilerText: ' injury ' } })).toBe('injury');
    expect(postContentWarning(undefined)).toBe('');
  });

  it('stays covered until that media item is revealed', () => {
    const post = { metadata: { isSensitive: true } };
    expect(isMediaConcealed({}, 'a', undefined)).toBe(false);
    expect(isMediaConcealed(post, 'a', undefined)).toBe(true);
    expect(isMediaConcealed(post, 'a', { revealedMedia: { b: true } })).toBe(true);
    expect(isMediaConcealed(post, 'a', { revealedMedia: { a: true } })).toBe(false);
  });

  it('opens with the content warning only when there is one to open', () => {
    const opened = { contentWarningOpen: true };
    expect(isMediaConcealed({ metadata: { spoilerText: 'injury' } }, 'a', opened)).toBe(false);
    expect(isMediaConcealed({ metadata: { isSensitive: true } }, 'a', opened)).toBe(true);
  });
});
