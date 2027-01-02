import { Text, View } from 'react-native';
import { Button } from '@oxy.so/bloom/button';
import { useTranslation } from 'react-i18next';
import type { RoomRadio } from '@/lib/syraApi';
import { openExternalLink } from '@/utils/openExternalLink';

/**
 * What a room says when it plays an official radio station: whose broadcast it
 * is, that it is played from the station's own website (it does not broadcast on
 * Mention), a link to that website and, for a station that broadcasts under a licence
 * that asks to be credited (CC BY-NC-SA), the licence, linked to the page that states it.
 *
 * `openExternalLink` opens the site in a new tab with `noopener,noreferrer` on the
 * web and in the in-app browser on a phone.
 */
export function RadioNotice({ radio }: { radio: RoomRadio }) {
  const { t } = useTranslation();
  return (
    <View className="mx-4 mt-4 rounded-2xl border border-border p-3" testID="radio-notice">
      <Text className="text-sm leading-5 text-foreground">
        {t('agora.radio.label', { station: radio.stationName })}
      </Text>
      <View className="mt-2 flex-row flex-wrap gap-2">
        <Button
          appearance="subtle"
          tone="accent"
          size="sm"
          accessibilityRole="link"
          onPress={() => void openExternalLink(radio.officialSiteUrl)}
        >
          {t('agora.radio.officialSite')}
        </Button>
        {radio.licence ? (
          <Button
            appearance="subtle"
            tone="neutral"
            size="sm"
            accessibilityRole="link"
            onPress={() => void openExternalLink(radio.licence?.url ?? '')}
          >
            {t('agora.radio.licence', { licence: radio.licence.name })}
          </Button>
        ) : null}
      </View>
    </View>
  );
}
