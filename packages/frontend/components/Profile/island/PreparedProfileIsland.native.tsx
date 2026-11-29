import { StyleSheet } from 'react-native';
import { BloomIsland } from '@/components/Feed/island/bloomIslandView';
import { preparedProfileKey } from './preparedProfiles';

/**
 * NATIVE: the Profile island a tap on this account's name composed ahead, drawn while the profile
 * loads (ProfileShell's `loadingContent`); `null` when no tap prepared one. The screen's own host
 * takes the same keyed composition once the profile's data is in.
 */
export function preparedProfileIsland(handle: string | undefined): React.ReactNode {
  const key = preparedProfileKey(handle);
  return key ? <BloomIsland island="ProfileIsland" islandKey={key} style={styles.island} /> : null;
}

const styles = StyleSheet.create({ island: { flex: 1 } });
