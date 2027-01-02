/** Native Mention has one Expo navigation tree; Deck is a desktop web workspace. */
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
} from 'expo-router';

// Chat has one Oxy session and navigation stack across the whole window.
export { useRouter as useRootRouter } from 'expo-router';
