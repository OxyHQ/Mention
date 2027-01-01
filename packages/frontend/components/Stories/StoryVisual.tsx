import { lazy, Suspense, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, type TextStyle } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Image } from 'expo-image';
import type { StoryLayer, StoryLayerStyle } from '@mention/shared-types/story';
import { OXY_CLOUD_URL } from '@oxy.so/core';
import { Avatar } from '@oxy.so/bloom/avatar';
import { useIsRtl, usePrefersReducedMotion } from '@oxy.so/bloom/hooks';
import { RiLinkM } from '@oxy.so/bloom/icons/RiLinkM';
import { RiMapPinLine } from '@oxy.so/bloom/icons/RiMapPinLine';
import { RiMusic2Line } from '@oxy.so/bloom/icons/RiMusic2Line';
import { formatGregorian, useBloomLocale } from '@oxy.so/bloom/locale';
import { Sticker } from '@oxy.so/bloom/sticker';
import { storyLinkAction } from './storyAudience';
import { storyLink, type StoryLink } from './storyLink';

const VideoPlayer = lazy(() => import('@/components/common/VideoPlayer'));

interface VisualProps {
  layer: StoryLayer;
  createdAt?: string;
  open?: (target: StoryLink) => void;
  paused: boolean;
  interactive: boolean;
}

// The plate and ink are author-selected colours on the canvas. Match the
// editor's contrast threshold so pale plates keep their dark lettering.
function lettering(
  { color, font, background, align, size }: StoryLayerStyle,
  rtl: boolean,
): TextStyle {
  const rgb = Number.parseInt(color.slice(1), 16);
  const light = (rgb >> 16) * 0.299 + ((rgb >> 8) & 255) * 0.587 + (rgb & 255) * 0.114 > 160;
  const neon = font === 'neon';
  return {
    fontSize: size ?? 28,
    color:
      neon || background === 'translucent'
        ? 'white'
        : background === 'none'
          ? color
          : light
            ? 'black'
            : 'white',
    backgroundColor:
      background === 'none' ? 'transparent' : background === 'solid' ? color : `${color}8C`,
    fontWeight: font === 'modern' ? '300' : font === 'strong' ? '800' : '600',
    fontFamily:
      font === 'serif'
        ? Platform.select({ ios: 'Georgia', default: 'serif' })
        : font === 'typewriter'
          ? Platform.select({ ios: 'Courier', default: 'monospace' })
          : undefined,
    textAlign: align === 'center' ? 'center' : (align === 'end') !== rtl ? 'right' : 'left',
    textTransform: font === 'strong' ? 'uppercase' : 'none',
    textShadowColor: neon ? color : 'black',
    textShadowRadius: neon ? 6 : background === 'none' ? 2 : 0,
  };
}

function Words({ layer }: Pick<VisualProps, 'layer'>) {
  const rtl = useIsRtl();
  return (
    <Text style={[styles.words, layer.style && lettering(layer.style, rtl)]}>{layer.text}</Text>
  );
}

function Print({
  layer,
  interactive,
  createdAt,
}: Pick<VisualProps, 'layer' | 'interactive' | 'createdAt'>) {
  const { t } = useTranslation();
  const locale = useBloomLocale();
  const [developed, setDeveloped] = useState(false);
  const at = layer.photo?.takenAt ?? createdAt;
  const stamp =
    at && formatGregorian(new Date(at), locale, { dateStyle: 'medium', timeStyle: 'short' });
  const develop = interactive && !developed ? () => setDeveloped(true) : undefined;
  return (
    <Pressable
      testID="story-print"
      disabled={!develop}
      pointerEvents={develop ? 'auto' : 'none'}
      onPress={develop}
      onLongPress={develop}
      accessibilityRole={develop ? 'button' : 'image'}
      accessibilityLabel={[layer.photo?.caption, stamp, develop && t('stories.reveal')]
        .filter(Boolean)
        .join(', ')}
      style={styles.print}
    >
      <Image
        source={{ uri: layer.image }}
        contentFit="cover"
        cachePolicy="memory"
        style={[styles.printImage, develop && styles.undeveloped]}
      />
      {!!layer.photo?.caption && (
        <Text numberOfLines={2} style={styles.title}>
          {layer.photo.caption}
        </Text>
      )}
      {!!stamp && <Text style={styles.detail}>{stamp}</Text>}
      {develop && <Text style={styles.title}>{t('stories.reveal')}</Text>}
    </Pressable>
  );
}

function Gif({ layer, paused }: Pick<VisualProps, 'layer' | 'paused'>) {
  const reduced = usePrefersReducedMotion();
  const poster = layer.image && (
    <Image
      source={{ uri: layer.image }}
      contentFit="contain"
      cachePolicy="memory"
      style={styles.gif}
    />
  );
  return !reduced && layer.videoUrl ? (
    <Suspense fallback={poster}>
      <VideoPlayer
        key={layer.videoUrl}
        gif
        src={layer.videoUrl}
        concealed={paused}
        style={styles.gif}
        contentFit="contain"
      />
    </Suspense>
  ) : (
    poster
  );
}

function Destination({ layer, open }: Pick<VisualProps, 'layer' | 'open'>) {
  const label = layer.text?.trim() || layer.location?.name;
  const target = storyLink(label === layer.text ? layer : { ...layer, text: label });
  const name =
    layer.kind === 'hashtag' && label
      ? `#${label.replace(/^#/, '')}`
      : layer.kind === 'mention' && label
        ? `@${label.replace(/^@/, '')}`
        : label || (target && 'url' in target ? new URL(target.url).host : undefined);
  if (!name) return null;
  const Icon =
    layer.kind === 'link' ? RiLinkM : layer.kind === 'location' ? RiMapPinLine : undefined;
  const content = (
    <View style={styles.label}>
      {Icon && <Icon width={18} height={18} fill="black" />}
      <Text style={styles.title} numberOfLines={2}>
        {name}
      </Text>
    </View>
  );
  if (!open || !target) return <View pointerEvents="none">{content}</View>;
  return (
    <Pressable accessibilityLabel={name} {...storyLinkAction(() => open(target))}>
      {content}
    </Pressable>
  );
}

export function StoryVisual({ layer, createdAt, interactive, open, paused }: VisualProps) {
  const { kind, image, text, subtitle } = layer;
  switch (kind) {
    case 'link':
    case 'hashtag':
    case 'mention':
    case 'location':
      return <Destination layer={layer} open={open} />;
    case 'avatar':
      return (
        image && (
          <View style={styles.ring}>
            <Avatar source={image} size={96} alt={text} />
          </View>
        )
      );
    case 'sticker':
      // Only catalogue animations are loaded. Third-party stickers retain their still.
      return (
        image && (
          <Sticker
            fallback={image}
            size={96}
            paused={paused}
            accessibilityLabel={text}
            animation={layer.url?.startsWith(`${OXY_CLOUD_URL}/`) ? layer.url : undefined}
          />
        )
      );
    case 'photo':
      if (!image) return null;
      return layer.photo?.frame === 'polaroid' ? (
        <Print layer={layer} createdAt={createdAt} interactive={interactive} />
      ) : (
        <Image
          source={{ uri: image }}
          cachePolicy="memory"
          style={styles.photo}
          contentFit="cover"
          accessibilityLabel={text}
        />
      );
    case 'gif':
      return <Gif layer={layer} paused={paused} />;
    case 'music': {
      const cover = layer.music?.coverUrl ?? image;
      return (
        <View style={styles.label}>
          {cover ? (
            <Image
              source={{ uri: cover }}
              cachePolicy="memory"
              style={styles.cover}
              contentFit="cover"
            />
          ) : (
            <RiMusic2Line width={24} height={24} fill="black" />
          )}
          <View className="shrink">
            <Text style={styles.title} numberOfLines={1}>
              {layer.music?.title ?? text}
            </Text>
            <Text style={styles.detail} numberOfLines={1}>
              {layer.music?.artist ?? subtitle}
            </Text>
          </View>
        </View>
      );
    }
    case 'reply':
      return (
        <View style={styles.label}>
          <Avatar source={image} name={subtitle} size={32} />
          <View className="shrink">
            {!!subtitle && (
              <Text style={styles.detail} numberOfLines={1}>
                {subtitle}
              </Text>
            )}
            <Text style={styles.title} numberOfLines={3}>
              {text}
            </Text>
          </View>
        </View>
      );
    case 'text':
      return <Words layer={layer} />;
    default:
      return null;
  }
}

// These are authored media, like the white photo print. The enclosing viewer
// and controls follow the reader's theme independently of the story.
const styles = StyleSheet.create({
  label: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 10,
    borderRadius: 12,
    backgroundColor: 'white',
  },
  title: { fontWeight: '600', fontSize: 16, flexShrink: 1, color: 'black' },
  detail: { fontSize: 12, color: 'rgba(0,0,0,0.65)' },
  cover: { width: 28, height: 28, borderRadius: 5 },
  ring: { padding: 3, borderRadius: 99, backgroundColor: 'white' },
  photo: { width: 168, aspectRatio: 0.8, borderRadius: 12 },
  print: {
    width: 168,
    backgroundColor: 'white',
    padding: 8,
    paddingBottom: 12,
    gap: 4,
    borderRadius: 3,
  },
  printImage: { width: '100%', aspectRatio: 1 },
  undeveloped: { opacity: 0.2 },
  gif: { width: 140, height: 140, backgroundColor: 'transparent' },
  words: {
    textAlign: 'center',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    overflow: 'hidden',
    color: 'white',
    fontSize: 18,
    fontWeight: '500',
    textShadowColor: 'black',
    textShadowRadius: 2,
  },
});
