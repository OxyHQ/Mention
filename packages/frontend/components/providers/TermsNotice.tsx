import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
// biome-ignore lint/style/noRestrictedImports: `ui/client` does not export the banner (services 15.3.0), and the package root puts the account screens in the initial bundle.
import { TermsNoticeBanner } from '@oxy.so/services/ui';

/**
 * Oxy's terms-change notice, floating over the top of every screen: in flow at
 * the root it would sit under the native status bar, or below the whole app.
 */
export function TermsNotice() {
  const insets = useSafeAreaInsets();
  return (
    <View
      pointerEvents="box-none"
      className="absolute z-50 w-full max-w-[620px] self-center"
      style={{ top: insets.top }}
    >
      <TermsNoticeBanner style={{ margin: 8 }} />
    </View>
  );
}
