import { VideoPlaybackMeasurement } from '../videoPlaybackMeasurement';

describe('VideoPlaybackMeasurement', () => {
  it('counts progressive playback and the last part of the first loop only', () => {
    const clip = new VideoPlaybackMeasurement(1);
    clip.sample(0, 0);
    clip.sample(0.25, 250);
    clip.sample(0.5, 500);
    clip.sample(0.75, 750);
    clip.sample(0, 1000);
    clip.sample(0.25, 1250);
    expect(clip.summary()).toEqual({ playedMs: 1000, activeMs: 1000, mediaDurationMs: 1000 });
  });

  it('rejects stagnant, suspended, seeking and replayed progress', () => {
    const clip = new VideoPlaybackMeasurement(10);
    clip.sample(0, 0);
    clip.sample(0.25, 250);
    clip.sample(0.25, 500); // buffering starts
    clip.interrupt();
    clip.sample(0.5, 5000); // the view resumes
    clip.sample(0.75, 5250);
    clip.sample(1, 6500); // JS callback gap without a transition event
    clip.sample(8, 6750); // unannounced discontinuity
    clip.sample(8.25, 7000);
    clip.interrupt(); // explicit user seek
    clip.sample(0, 7250);
    clip.sample(0.25, 7500);
    expect(clip.summary()).toEqual({ playedMs: 750, activeMs: 750, mediaDurationMs: 10_000 });
  });

  it('never counts more media than the bounded sample cadence can explain', () => {
    const clip = new VideoPlaybackMeasurement();
    clip.sample(0, 0);
    clip.sample(0.35, 250);
    clip.sample(0.5, 500);
    clip.setDuration(Number.POSITIVE_INFINITY);
    expect(clip.summary()).toEqual({ playedMs: 400, activeMs: 400, mediaDurationMs: undefined });
  });

  it('distinguishes actively watched wall time from media progress at other speeds', () => {
    const video = new VideoPlaybackMeasurement(10);
    video.sample(0, 0, 2);
    video.sample(0.5, 250, 2);
    video.interrupt();
    video.sample(0.5, 500, 0.5);
    video.sample(0.625, 750, 0.5);
    expect(video.summary()).toEqual({ playedMs: 625, activeMs: 500, mediaDurationMs: 10_000 });
  });
});
