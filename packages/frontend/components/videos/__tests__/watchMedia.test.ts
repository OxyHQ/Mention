import { mayRecommend } from '../watchQueue';
import type { WatchPost } from '../watchVideo';
import { watchChapters, qualityRows, postMedia } from '../watchMedia';
import { watchCues, watchCueAt } from '../webVtt';
import { watchVideo } from '../watchVideo';

it('extracts ordered chapters from a description, accepting punctuation, CRLFs and hours', () => {
  const text = 'My trip\r\n[00:00] — Boarding\r\n0:10 · Flight   \n(01:00:05) Landing';
  expect(watchChapters(text, 3615)).toEqual([
    { start: 0, title: 'Boarding' },
    { start: 10, title: 'Flight' },
    { start: 3605, title: 'Landing' },
  ]);
  expect(watchChapters(text, 3614)).toEqual([]);
  expect(watchChapters('0:01 A\n0:13 B\n0:23 C')).toEqual([]);
  expect(watchChapters('0:00 A\n0:09 B\n0:20 C')).toEqual([]);
  expect(watchChapters('0:00 A\n0:10 B\n0:09 C')).toEqual([]);
  expect(watchChapters('0:00 A\n0:10 B\n0:65 C\n0:257 D')).toEqual([]);
  expect(watchChapters('0:00 A\n0:10 B')).toEqual([]);
});

it('keeps the original decoder index of the best stream for each resolution', () => {
  expect(
    qualityRows([
      { height: 720, bitrate: 450 },
      { height: NaN },
      { height: 0 },
      { height: 1080 },
      { height: 720, bitrate: 890 },
      { height: 720, bitrate: 332 },
    ]),
  ).toEqual([
    { id: '3', height: 1080, label: '1080p' },
    { id: '4', height: 720, label: '720p' },
  ]);
});

it('reads the selected attachment only and does not offer an unready subtitle', () => {
  const post = {
    id: 'a',
    content: {
      media: [
        { type: 'image', id: 'cover' },
        {
          type: 'video',
          id: 'file',
          url: 'https://video.example/movie.mp4',
          captions: [
            { lang: 'ca', label: 'Català', auto: false, url: '/watch/a/subtitles/ca.vtt' },
            { lang: 'en', label: 'English', auto: true },
          ],
        },
      ],
    },
    metadata: { visibility: 'public' },
  } as WatchPost;
  const video = watchVideo(post, null, 1);
  if (!video) throw Error('Fixture failed');
  expect(postMedia(video, 'reader')).toEqual({
    queueKey: 'reader',
    chapters: [],
    captions: [{ language: 'ca', label: 'Català', url: '/watch/a/subtitles/ca.vtt' }],
  });
  expect(mayRecommend(post)).toBe(true);
  for (const metadata of [
    { visibility: 'private' },
    { spoilerText: 'Warning' },
    { isSensitive: true },
    { recipients: ['a'] },
  ]) {
    expect(mayRecommend({ ...post, metadata } as WatchPost)).toBe(false);
  }
});

it('selects only active WebVTT cue text and ignores metadata, styling and malformed timings', () => {
  const cues = watchCues(
    [
      'WEBVTT\r\n\r\nNOTE not a subtitle\r\n00:00.100 --> 00:01.000\r\nHidden\r\n',
      'end\n01:00:02.003 --> 01:00:04.000 line:10%\nFinal',
      '00:00.500 --> 00:01.500\n<v A>One &amp; <b>two</b>\n&lt;three&gt;',
      '00:99.001 --> 00:99.002\nImpossible',
      '00:01.500 --> 00:01.500\nEmpty',
    ].join('\n\n'),
  );
  expect(cues).toHaveLength(2);
  expect(watchCueAt(cues, 0.499)).toBeUndefined();
  expect(watchCueAt(cues, 0.5)).toBe('One & two\n<three>');
  expect(watchCueAt(cues, 1.5)).toBeUndefined();
  expect(watchCueAt(cues, 3602.003)).toBe('Final');
  expect(watchCueAt(cues, 3604)).toBeUndefined();
});

it('keeps comparisons and escaped text in cues, without voice or timing annotations', () => {
  const [cue] = watchCues(
    "00:01.000 --> 00:06.000\n<v Ana's voice>2 < 3 and 4 > 2 <00:02.000><b>yes</b> &lt;ok&gt; <",
  );
  expect(cue.text).toBe('2 < 3 and 4 > 2 yes <ok> <');
});
