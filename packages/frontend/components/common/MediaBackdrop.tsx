import React, { useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import { frameMedia } from '@/utils/mediaFit';

/**
 * `blurRadius` is not one unit across platforms. Web turns it into a CSS
 * `blur()` in layout pixels; iOS blurs the decoded bitmap with half of it;
 * Android blurs a quarter-size copy of that bitmap and caps it at 25.
 */
const BLUR_RADIUS = Platform.select({ web: 24, android: 12, default: 40 });

/**
 * How far the blurred copy overhangs its box. A CSS blur fades towards the
 * element's edges; the overhang keeps that fade outside the clipped area.
 */
const BLEED = 48;

/** Sets the whole picture apart from its enlarged copy. */
const DIM_COLOR = 'rgba(0, 0, 0, 0.3)';

interface MediaBackdropProps {
  /** The URL the foreground draws, so both come out of one download and cache. */
  uri: string;
  transition?: number;
  onError?: () => void;
}

/**
 * The picture enlarged and blurred, filling its parent behind the whole copy of
 * it. A still image: never a second decoder, never a live blur over video.
 *
 * Render it BEFORE the foreground, and only where the foreground itself is
 * shown — it draws the picture, so anything that hides one must hide both.
 */
export const MediaBackdrop = React.memo<MediaBackdropProps>(({ uri, transition, onError }) => (
  <View
    style={styles.clip}
    pointerEvents="none"
    aria-hidden
    accessibilityElementsHidden
    importantForAccessibility="no-hide-descendants"
    testID="media-backdrop"
  >
    <View style={styles.bleed}>
      <Image
        source={{ uri }}
        style={styles.image}
        contentFit="cover"
        blurRadius={BLUR_RADIUS}
        transition={transition}
        cachePolicy="memory-disk"
        priority="low"
        accessible={false}
        onError={onError}
      />
    </View>
    <View style={styles.dim} />
  </View>
));
MediaBackdrop.displayName = 'MediaBackdrop';

interface PosterWithBackdropProps {
  uri: string;
  /** Width / height of the box the parent gives it. */
  boxAspectRatio: number;
  /** The media's stored shape; without it the loaded poster's own is used. */
  aspectRatio?: number;
  transition?: number;
  onError?: () => void;
}

/**
 * A still poster filling its parent: cropped to fill when its shape is close to
 * the box's, whole over a {@link MediaBackdrop} when it is not.
 */
export const PosterWithBackdrop = React.memo<PosterWithBackdropProps>(
  ({ uri, boxAspectRatio, aspectRatio, transition, onError }) => {
    // Tied to the URI it was learned from, so a recycled cell starts over.
    const [loaded, setLoaded] = useState<{ uri: string; aspectRatio: number }>();
    const isLoaded = loaded?.uri === uri;
    const ratio = aspectRatio ?? (isLoaded ? loaded.aspectRatio : undefined);
    const framing = frameMedia(ratio, { width: boxAspectRatio, height: 1 });
    const whole = framing?.contentFit === 'contain';

    return (
      <>
        {/* Only once the poster is in the cache: no second request for it, and
            none at all for a cell the browser has not loaded yet. */}
        {whole && isLoaded ? <MediaBackdrop uri={uri} transition={transition} /> : null}
        <Image
          source={{ uri }}
          style={styles.image}
          contentFit={whole ? 'contain' : 'cover'}
          transition={transition}
          cachePolicy="memory-disk"
          onLoad={(event) =>
            setLoaded({ uri, aspectRatio: event.source.width / event.source.height })
          }
          onError={onError}
        />
      </>
    );
  },
);
PosterWithBackdrop.displayName = 'PosterWithBackdrop';

const styles = StyleSheet.create({
  clip: {
    ...StyleSheet.absoluteFill,
    overflow: 'hidden',
  },
  bleed: {
    position: 'absolute',
    top: -BLEED,
    right: -BLEED,
    bottom: -BLEED,
    left: -BLEED,
  },
  image: {
    width: '100%',
    height: '100%',
  },
  dim: {
    ...StyleSheet.absoluteFill,
    backgroundColor: DIM_COLOR,
  },
});
