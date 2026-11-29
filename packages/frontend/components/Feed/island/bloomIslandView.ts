/**
 * The `BloomIsland` native view (bloomc's `:bloom-islands`), registered once, in a module of its
 * own: a caller that only draws a keyed island (a prepared Profile) need not load the island
 * host's interactions.
 */
import { requireNativeComponent, type ViewProps } from 'react-native';

interface NativeIslandProps extends ViewProps {
  island: string;
  islandKey?: string;
  props?: string;
  themePreset?: string;
  themeScheme?: string;
  /** The theme's resolved colours (`useColorTokens()`), as JSON: they win over the preset's. */
  themeColors?: string;
}

export const BloomIsland = requireNativeComponent<NativeIslandProps>('BloomIsland');
