/**
 * `:bloom-islands`' keyed channel (Bloom #1080), on its own so that what only sends an island its
 * data (the tab bar's press-in, `prepareNotificationsIsland`) loads none of `islandHost`'s UI. Null
 * on web and in a build without `:bloom-islands`.
 */
import { TurboModuleRegistry, type TurboModule } from 'react-native';

/** `:bloom-islands`' keyed channel: a keyed island's data, set off React's commit. */
interface BloomIslandsModule extends TurboModule {
  setProps(key: string, json: string): void;
  /**
   * Composes the key's island ahead of its host (a screen about to be pushed), so the host draws
   * it at once (Bloom #1080). Absent from an older native build: call it guarded.
   */
  prepare?(key: string, island: string): void;
  setTheme(key: string, preset: string | null, scheme: string | null, colors: string | null): void;
}

export const islands = TurboModuleRegistry.get<BloomIslandsModule>('BloomIslands');
