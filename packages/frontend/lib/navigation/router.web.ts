/** App routing defaults to Expo; Bloom provides independent scopes inside panels. */
export type { Href } from 'expo-router';
export {
  Link,
  Redirect,
  Slot,
  useRouter,
  usePathname,
  useLocalSearchParams,
  useGlobalSearchParams,
  useIsFocused,
  useFocusEffect,
} from '@oxy.so/bloom/panel-routing/expo-router';

// Chat has one Oxy session and navigation stack across the whole window.
export { useRouter as useRootRouter } from 'expo-router';
