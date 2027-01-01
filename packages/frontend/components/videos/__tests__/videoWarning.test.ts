import {
  concealVideo,
  isVideoWarned,
  revealVideo,
  useRevealedVideos,
  videoConsentKey,
  videoContentWarning,
} from '../videoWarning';
import type { WatchPost } from '../watchVideo';

const post = (metadata: Partial<WatchPost['metadata']>) =>
  ({ metadata }) as Pick<WatchPost, 'metadata'>;

it('hides a preview for sensitive media or a written content warning', () => {
  expect(isVideoWarned(post({}))).toBe(false);
  expect(isVideoWarned(post({ spoilerText: '   ' }))).toBe(false);
  expect(isVideoWarned(post({ isSensitive: true }))).toBe(true);
  expect(isVideoWarned(post({ spoilerText: ' spoilers ' }))).toBe(true);
  expect(videoContentWarning(post({ spoilerText: ' spoilers ' }))).toBe('spoilers');
});

it('remembers an opened video until it is concealed again', () => {
  const consent = videoConsentKey('a', 'first');
  revealVideo(consent);
  expect(useRevealedVideos.getState().ids.has(consent)).toBe(true);
  expect(useRevealedVideos.getState().ids.has(videoConsentKey('a', 'second'))).toBe(false);
  expect(useRevealedVideos.getState().ids.has(videoConsentKey('a', undefined))).toBe(false);
  concealVideo(consent);
  expect(useRevealedVideos.getState().ids.has(consent)).toBe(false);
});
