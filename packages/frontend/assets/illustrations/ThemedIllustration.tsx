// Generated from Oxy Services by compile-illustrations.mjs.
import { parseRgb, useTheme } from '@oxy.so/bloom/theme';
import { lazy, Suspense, useMemo, type ComponentType } from 'react';
import { View } from 'react-native';
import { SvgXml } from 'react-native-svg';

type PaintRole = 'surface' | 'vivid' | 'secondary';
type Paint = Record<PaintRole, string>;

export interface IllustrationProps {
  size: number;
}

const paintAttributes =
  /fill="(#[0-9a-fA-F]{6})" data-bloom-role="(surface|vivid|secondary)" data-bloom-strength="([0-9]{1,3})"/g;

/** Resolve just the annotated SVG fills. Unmarked paths retain their own colors. */
export function paintIllustration(svg: string, paint: Paint): string {
  const palette = {
    surface: parseRgb(paint.surface),
    vivid: parseRgb(paint.vivid),
    secondary: parseRgb(paint.secondary),
  };

  return svg.replace(
    paintAttributes,
    (_match, original: string, role: PaintRole, strength: string) => {
      const base = parseRgb(original);
      const tint = palette[role];
      if (!base || !tint) return `fill="${original}"`;

      const weight = Number(strength) / 100;
      const red = Math.round(base.r * (1 - weight) + tint.r * weight);
      const green = Math.round(base.g * (1 - weight) + tint.g * weight);
      const blue = Math.round(base.b * (1 - weight) + tint.b * weight);
      return `fill="rgb(${red},${green},${blue})"`;
    },
  );
}

export function ThemedIllustration({ svg, size }: IllustrationProps & { svg: string }) {
  const { colors } = useTheme();
  // Older Bloom versions expose the same surface and brand roles as primaryLight and tint.
  const surface = colors.primaryLight;
  const vivid = 'vivid' in colors && typeof colors.vivid === 'string' ? colors.vivid : colors.tint;
  const secondary = colors.secondary;
  const xml = useMemo(
    () => paintIllustration(svg, { surface, vivid, secondary }),
    [svg, surface, vivid, secondary],
  );

  return <SvgXml xml={xml} width={size} height={size} aria-hidden />;
}

/** Keep vector geometry off the initial web chunk and reserve the illustration slot while it loads. */
export function lazyIllustration(load: () => Promise<{ default: string } | string>) {
  return lazy(async () => {
    const module = await load();
    const svg = typeof module === 'string' ? module : module.default;
    return {
      default: ({ size }: IllustrationProps) => <ThemedIllustration svg={svg} size={size} />,
    };
  });
}

export function IllustrationSlot({
  art: Picture,
  size,
}: IllustrationProps & { art: ComponentType<IllustrationProps> }) {
  return (
    <Suspense fallback={<View aria-hidden style={{ width: size, height: size }} />}>
      <Picture size={size} />
    </Suspense>
  );
}
