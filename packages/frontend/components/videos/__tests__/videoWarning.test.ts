import { concealVideo, revealVideo, useRevealedVideos } from '../videoWarning';

it('remembers an opened video until it is concealed again', () => {
  revealVideo('a');
  expect(useRevealedVideos.getState().ids.has('a')).toBe(true);
  concealVideo('a');
  expect(useRevealedVideos.getState().ids.has('a')).toBe(false);
});
