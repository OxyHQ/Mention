/**
 * How a picture or a video sits in a box of another shape.
 *
 * Close enough shapes FILL the box: cropping a sliver costs less than drawing
 * the picture twice. Anything further apart shows the WHOLE picture, centred,
 * with a blurred copy of it filling the rest (`components/common/MediaBackdrop`).
 */

/**
 * How far two aspect ratios may be apart and still fill: the wider over the
 * narrower. 1.15 means filling never hides more than 13% of the picture.
 */
const FILL_RATIO_TOLERANCE = 1.15;

/** Narrower than this is a phone held upright, whatever its height says. */
const WIDE_WINDOW_MIN_WIDTH = 600;

export interface MediaBox {
  width: number;
  height: number;
}

export interface MediaRect extends MediaBox {
  left: number;
  top: number;
}

export interface MediaFraming {
  contentFit: 'cover' | 'contain';
  /** Where the whole picture sits; present only when it leaves part of the box free. */
  rect?: MediaRect;
}

const isShape = (value: number): boolean => Number.isFinite(value) && value > 0;

/**
 * Desktop, and a tablet or phone on its side. The width floor matters on mobile
 * web, where an open keyboard leaves an upright phone's window wider than tall.
 */
export function isWideWindow({ width, height }: MediaBox): boolean {
  return width >= WIDE_WINDOW_MIN_WIDTH && width > height;
}

/**
 * How media of `aspectRatio` (width / height) is framed in `box`, or
 * `undefined` while either shape is unknown — the caller keeps its own default.
 */
export function frameMedia(
  aspectRatio: number | undefined,
  { width, height }: MediaBox,
): MediaFraming | undefined {
  if (aspectRatio === undefined || !isShape(aspectRatio)) return undefined;
  if (!isShape(width) || !isShape(height)) return undefined;
  const boxRatio = width / height;
  if (Math.max(aspectRatio / boxRatio, boxRatio / aspectRatio) <= FILL_RATIO_TOLERANCE) {
    return { contentFit: 'cover' };
  }
  const wider = aspectRatio > boxRatio;
  const rectWidth = wider ? width : height * aspectRatio;
  const rectHeight = wider ? width / aspectRatio : height;
  return {
    contentFit: 'contain',
    rect: {
      left: (width - rectWidth) / 2,
      top: (height - rectHeight) / 2,
      width: rectWidth,
      height: rectHeight,
    },
  };
}
