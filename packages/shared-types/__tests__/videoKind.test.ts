import { describe, expect, it } from 'bun:test';
import {
  CLIPS_MIN_HEIGHT_TO_WIDTH,
  GIF_LIKE_MAX_BITRATE_BPS,
  GIF_LIKE_MAX_DURATION_SEC,
  GIF_LIKE_MAX_EDGE_PX,
  isClipsVideo,
  isGifLikeMedia,
  type VideoKindFacts,
} from '../src/videoKind';

/** A plain 30 s 1080p video with sound: a real video by every signal. */
const REAL: VideoKindFacts = {
  type: 'video',
  width: 1920,
  height: 1080,
  durationSec: 30,
  sizeBytes: 12_000_000,
  mime: 'video/mp4',
};

describe('isClipsVideo', () => {
  it('opens a tall video in Clips and a wide or square one in Watch', () => {
    expect(isClipsVideo({ type: 'video', width: 1080, height: 1920 })).toBe(true); // 9:16
    expect(isClipsVideo({ type: 'video', width: 1080, height: 1350 })).toBe(true); // 4:5
    expect(isClipsVideo({ type: 'video', width: 1080, height: 1080 })).toBe(false); // 1:1
    expect(isClipsVideo({ type: 'video', width: 1920, height: 1080 })).toBe(false); // 16:9
  });

  it('draws the line at CLIPS_MIN_HEIGHT_TO_WIDTH, the one Oxy labels portrait by', () => {
    expect(CLIPS_MIN_HEIGHT_TO_WIDTH).toBe(1.1);
    expect(isClipsVideo({ type: 'video', width: 1000, height: 1100 })).toBe(true);
    expect(isClipsVideo({ type: 'video', width: 1000, height: 1099 })).toBe(false);
  });

  it('reads the stored ratio before the size, and the label only when neither is known', () => {
    // aspectRatio is width / height.
    expect(isClipsVideo({ type: 'video', aspectRatio: 9 / 16, width: 1920, height: 1080 })).toBe(
      true,
    );
    expect(isClipsVideo({ type: 'video', orientation: 'portrait' })).toBe(true);
    expect(isClipsVideo({ type: 'video', orientation: 'landscape' })).toBe(false);
    expect(isClipsVideo({ type: 'video', orientation: 'square' })).toBe(false);
    // Nothing known: Clips, where any shape plays letterboxed.
    expect(isClipsVideo({ type: 'video' })).toBe(true);
  });
});

describe('isGifLikeMedia', () => {
  it('leaves a real video and a picture alone', () => {
    expect(isGifLikeMedia(REAL)).toBe(false);
    expect(isGifLikeMedia({ type: 'image', width: 100, height: 100 })).toBe(false);
  });

  it('calls a GIF GIF-like', () => {
    expect(isGifLikeMedia({ type: 'gif' })).toBe(true);
  });

  it('calls a video shorter than GIF_LIKE_MAX_DURATION_SEC GIF-like', () => {
    expect(GIF_LIKE_MAX_DURATION_SEC).toBe(10);
    expect(isGifLikeMedia({ ...REAL, durationSec: 9.9, sizeBytes: undefined })).toBe(true);
    expect(isGifLikeMedia({ ...REAL, durationSec: 10, sizeBytes: undefined })).toBe(false);
  });

  it('calls a video with no audio track GIF-like, and abstains while that is unknown', () => {
    expect(isGifLikeMedia({ ...REAL, hasAudio: false })).toBe(true);
    expect(isGifLikeMedia({ ...REAL, hasAudio: true })).toBe(false);
    expect(isGifLikeMedia({ ...REAL, hasAudio: undefined })).toBe(false);
  });

  it('calls an animated image turned video GIF-like', () => {
    expect(isGifLikeMedia({ ...REAL, mime: 'image/gif' })).toBe(true);
    expect(isGifLikeMedia({ ...REAL, mime: ' Image/WebP ' })).toBe(true);
  });

  it('calls a video no bigger than GIF_LIKE_MAX_EDGE_PX on its longest side GIF-like', () => {
    const edge = GIF_LIKE_MAX_EDGE_PX;
    expect(isGifLikeMedia({ ...REAL, width: edge, height: 180, sizeBytes: undefined })).toBe(true);
    expect(isGifLikeMedia({ ...REAL, width: edge + 1, height: 180, sizeBytes: undefined })).toBe(
      false,
    );
  });

  it('calls a video under GIF_LIKE_MAX_BITRATE_BPS GIF-like', () => {
    const bytesAt = (bps: number) => (bps * 30) / 8;
    expect(isGifLikeMedia({ ...REAL, sizeBytes: bytesAt(GIF_LIKE_MAX_BITRATE_BPS - 1) })).toBe(
      true,
    );
    expect(isGifLikeMedia({ ...REAL, sizeBytes: bytesAt(GIF_LIKE_MAX_BITRATE_BPS) })).toBe(false);
  });

  it('abstains on every signal whose fact is unknown', () => {
    expect(isGifLikeMedia({ type: 'video' })).toBe(false);
    // A size with no duration says nothing of the bitrate.
    expect(isGifLikeMedia({ type: 'video', sizeBytes: 10 })).toBe(false);
  });
});
