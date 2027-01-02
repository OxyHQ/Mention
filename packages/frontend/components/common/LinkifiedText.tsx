import type React from 'react';
import { useMemo } from 'react';
import { Text, StyleSheet, type StyleProp, type TextStyle } from 'react-native';
import { Link, type Href } from '@/lib/navigation/router';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { ProfileHoverCard } from '@/components/ProfileHoverCard';
import {
  scanTextEntities,
  toOpenableUrl,
  trimUrlTrailingPunctuation,
} from '@mention/shared-types/textEntities';
import { scanLinkifyEntities } from '@/utils/linkifyPattern';
import { cashtagForHashtag, cashtagMark, cashtagSearchPath, cashtagSymbol } from '@/utils/cashtags';
import { openExternalLink } from '@/utils/openExternalLink';

interface LinkifiedTextProps {
  text: string;
  /** Emit text runs inside an existing Text host; the parent owns its text styling. */
  inline?: boolean;
  style?: StyleProp<TextStyle>;
  className?: string;
  linkStyle?: StyleProp<TextStyle>;
  suffix?: React.ReactNode;
  /** Clamp the rendered text to N lines (forwarded to the root <Text>). */
  numberOfLines?: number;
  /**
   * Full source text for link destinations when `text` is a truncated prefix.
   * Labels still come from `text`; a URL beginning at the same character offset
   * opens the complete source URL instead of the visibly cut prefix.
   */
  linkTargetText?: string;
  /** A profile preview links to other people without opening nested previews. */
  disableHoverCard?: boolean;
  onOpenLink?: () => void;
}

/**
 * A click on an in-app link stops at the link: this text usually sits inside a
 * pressable post row, which would otherwise open the post as well.
 */
function stopAtLink(event: { stopPropagation(): void }, onOpenLink?: () => void): void {
  event.stopPropagation();
  onOpenLink?.();
}

/**
 * `rel="nofollow"` on the web anchor, for a profile link nobody has verified
 * (see `LinkifyEntity.unverified`). Set on the `Text` itself: `Link asChild`
 * hands its own `rel` to the child as a bare prop, and react-native-web writes
 * only `hrefAttrs.rel` to the `<a>`. Native ignores it.
 */
const NOFOLLOW = { hrefAttrs: { rel: 'nofollow' } } as object;

// Renders text with clickable @mentions, #hashtags, $cashtags, and URLs.
// In-app destinations are expo-router `Link`s — on web, real `<a href>`s that
// a crawler follows and a reader can open in a new tab.
export const LinkifiedText: React.FC<LinkifiedTextProps> = ({
  text,
  inline = false,
  style,
  className,
  linkStyle,
  suffix,
  numberOfLines,
  linkTargetText,
  disableHoverCard,
  onOpenLink,
}) => {
  const nodes = useMemo(() => {
    if (!text) return null;

    // Flattened: a `Link asChild` merges its own props into the link's `Text`,
    // and that merge cannot take a style array.
    const flatLinkStyle = StyleSheet.flatten(linkStyle);
    const linkText = (
      href: Href,
      label: React.ReactNode,
      linkKey?: string,
      unverified?: boolean,
      accessibilityLabel?: string,
    ) => (
      <Link
        key={linkKey}
        href={href}
        push
        asChild
        onPress={onOpenLink ? (event) => stopAtLink(event, onOpenLink) : stopAtLink}
      >
        <Text
          className="text-primary"
          style={flatLinkStyle}
          accessibilityLabel={accessibilityLabel}
          {...(unverified ? NOFOLLOW : null)}
        >
          {label}
        </Text>
      </Link>
    );

    const elements: React.ReactNode[] = [];
    const fullUrlByStart = new Map<number, string>();
    if (linkTargetText && linkTargetText !== text) {
      for (const entity of scanTextEntities(linkTargetText, { kinds: ['url'] })) {
        fullUrlByStart.set(entity.start, trimUrlTrailingPunctuation(entity.value).url);
      }
    }

    let lastIndex = 0;
    let key = 0;

    // Plain prose goes in as a STRING, not a styleless <Text>. The root <Text>
    // below already carries every style this run would inherit, so the wrapper
    // drew nothing — and under NativeWind's global class-name polyfill each one
    // is a `react-native-css` interop component (two useContext, two useState,
    // an effect and a rule evaluation) plus its own host text node. Every post
    // with a body paid at least one; a post with N entities paid up to N+1.
    // Strings in a children array need no key, so nothing else changes.
    const pushText = (t: string) => {
      if (!t) return;
      elements.push(t);
    };

    for (const entity of scanLinkifyEntities(text)) {
      // Everything between the previous entity and this one is plain prose.
      pushText(text.slice(lastIndex, entity.start));
      lastIndex = entity.end;

      if (entity.kind === 'mentionDisplay') {
        elements.push(
          <MentionTextLink
            key={`m-${key++}`}
            disableHoverCard={disableHoverCard}
            onOpenLink={onOpenLink}
            destination={entity.value}
            label={entity.label}
            unverified={entity.unverified}
            linkStyle={linkStyle}
          />,
        );
      } else if (entity.kind === 'federatedHandle') {
        // The handle already names its host, so it routes verbatim — no
        // normalization, and nothing inferred about which instance it is on.
        const linkKey = `f-${key++}`;
        const content = linkText(`/@${entity.value}`, entity.raw, linkKey, entity.unverified);
        elements.push(
          disableHoverCard ? (
            content
          ) : (
            <ProfileHoverCard key={linkKey} username={entity.value}>
              {content}
            </ProfileHoverCard>
          ),
        );
      } else if (entity.kind === 'url') {
        const { url, trailing } = trimUrlTrailingPunctuation(entity.value);
        const href = toOpenableUrl(fullUrlByStart.get(entity.start) ?? url);
        elements.push(
          <Text
            key={`u-${key++}`}
            className="text-primary"
            style={linkStyle}
            onPress={() => {
              onOpenLink?.();
              openExternalLink(href);
            }}
          >
            {url}
          </Text>,
        );
        // Punctuation that merely trailed the URL belongs to the sentence.
        pushText(trailing);
      } else if (entity.kind === 'hashtag') {
        const symbol = cashtagForHashtag(entity.value);
        const href = symbol
          ? cashtagSearchPath(symbol)
          : (`/hashtag/${encodeURIComponent(entity.value)}` as const);
        elements.push(linkText(href, entity.raw, `h-${key++}`));
      } else if (entity.kind === 'cashtag') {
        const symbol = cashtagSymbol(entity.value);
        const ticker = `$${entity.value}`;
        elements.push(
          linkText(
            symbol ? cashtagSearchPath(symbol) : `/search/${encodeURIComponent(ticker)}`,
            symbol ? cashtagMark(symbol) : entity.raw,
            `c-${key++}`,
            undefined,
            symbol?.sign ? ticker : undefined,
          ),
        );
      }
    }

    pushText(text.slice(lastIndex));
    return elements;
  }, [text, linkStyle, linkTargetText, disableHoverCard, onOpenLink]);

  if (!text) return null;
  if (inline)
    return (
      <>
        {nodes}
        {suffix}
      </>
    );
  return (
    <Text style={style} className={className} numberOfLines={numberOfLines}>
      {nodes}
      {suffix}
    </Text>
  );
};

export default LinkifiedText;

/** Shared identity navigation for plain and formatted post bodies. */
export function MentionTextLink({
  destination,
  label,
  unverified,
  linkStyle,
  disableHoverCard,
  onOpenLink,
}: {
  destination: string;
  disableHoverCard?: boolean;
  onOpenLink?: () => void;
  label: React.ReactNode;
  unverified?: boolean;
  linkStyle?: StyleProp<TextStyle>;
}) {
  const sourceUrl = /^https?:\/\//i.test(destination);
  const handle = sourceUrl
    ? undefined
    : (getNormalizedUserHandle({ username: destination }) ?? undefined);
  const href = sourceUrl
    ? `/mention?uri=${encodeURIComponent(destination)}`
    : handle
      ? `/@${handle}`
      : undefined;
  const content = href ? (
    <Link
      href={href as Href}
      push
      asChild
      onPress={onOpenLink ? (event) => stopAtLink(event, onOpenLink) : stopAtLink}
    >
      <Text
        className="text-primary"
        style={StyleSheet.flatten(linkStyle)}
        {...(sourceUrl || unverified ? NOFOLLOW : null)}
      >
        {label}
      </Text>
    </Link>
  ) : (
    <Text className="text-primary" style={linkStyle}>
      {label}
    </Text>
  );
  return sourceUrl || disableHoverCard ? (
    content
  ) : (
    <ProfileHoverCard username={handle}>{content}</ProfileHoverCard>
  );
}
