import { frameMedia, isWideWindow } from '../mediaFit';

const LANDSCAPE_BOX = { width: 320, height: 180 };

describe('frameMedia', () => {
  it('fills a box of the same shape, or one close to it', () => {
    for (const ratio of [16 / 9, 1.85, 1.6]) {
      expect(frameMedia(ratio, LANDSCAPE_BOX)).toEqual({ contentFit: 'cover' });
    }
  });

  it('shows a taller video whole, centred between the sides', () => {
    expect(frameMedia(9 / 16, LANDSCAPE_BOX)).toEqual({
      contentFit: 'contain',
      rect: { left: 109.375, top: 0, width: 101.25, height: 180 },
    });
  });

  it('shows a wider video whole, centred between top and bottom', () => {
    expect(frameMedia(16 / 9, { width: 400, height: 800 })).toEqual({
      contentFit: 'contain',
      rect: { left: 0, top: 287.5, width: 400, height: 225 },
    });
  });

  it('stops filling once cropping would hide more than 13% of the picture', () => {
    const square = { width: 100, height: 100 };
    expect(frameMedia(1.15, square)?.contentFit).toBe('cover');
    expect(frameMedia(1.16, square)?.contentFit).toBe('contain');
    expect(frameMedia(1 / 1.15, square)?.contentFit).toBe('cover');
    expect(frameMedia(1 / 1.16, square)?.contentFit).toBe('contain');
  });

  it('answers nothing while either shape is unknown', () => {
    expect(frameMedia(undefined, LANDSCAPE_BOX)).toBeUndefined();
    for (const ratio of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(frameMedia(ratio, LANDSCAPE_BOX)).toBeUndefined();
    }
    expect(frameMedia(1, { width: 0, height: 180 })).toBeUndefined();
    expect(frameMedia(1, { width: 320, height: 0 })).toBeUndefined();
  });
});

describe('isWideWindow', () => {
  it('takes a desktop window and a tablet or phone on its side', () => {
    expect(isWideWindow({ width: 1440, height: 900 })).toBe(true);
    expect(isWideWindow({ width: 1180, height: 820 })).toBe(true);
    expect(isWideWindow({ width: 844, height: 390 })).toBe(true);
  });

  it('leaves out a phone or tablet held upright', () => {
    expect(isWideWindow({ width: 390, height: 844 })).toBe(false);
    expect(isWideWindow({ width: 820, height: 1180 })).toBe(false);
  });

  it('is not fooled by an upright phone whose keyboard is open', () => {
    expect(isWideWindow({ width: 390, height: 340 })).toBe(false);
  });
});
