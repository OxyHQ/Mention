import { useCallback } from 'react';
import { Linking, Platform } from 'react-native';
import { useTranslation } from 'react-i18next';
import { logger } from '@oxy.so/core/logger';
import { useTheme } from '@oxy.so/bloom/theme';
import { RiDownloadLine } from '@oxy.so/bloom/icons/RiDownloadLine';
import { OxyEarth } from '@oxy.so/bloom/icons/OxyEarth';
import { alloStoreUrl, type AlloLinks } from '@/lib/alloLinks';
import { showActionMenu } from '@/components/common/ActionMenu';
import { ALLO_APP_STORE_URL, ALLO_PLAY_STORE_URL } from '@/config';
import { openExternalLink } from '@/utils/openExternalLink';

import { useRootRouter } from '@/lib/navigation/router';
import { chatHandoff } from '@/lib/chatNavigation';

/** Web keeps the conversation in Mention. Device links retain the store fallback. */
export function useOpenInAllo() {
  const { t } = useTranslation();
  const router = useRootRouter();
  const theme = useTheme();
  return useCallback(
    (links: AlloLinks | null, notInstalledLabel: string, navigation?: 'replace') => {
      if (!links) return;
      if (Platform.OS === 'web') {
        const href = chatHandoff(links);
        if (href) router[navigation ?? 'push'](href);
        return;
      }
      // The OS is authoritative. canOpenURL may say no for a working app
      // on versions of Android and iOS with restricted scheme discovery.
      void Linking.openURL(links.app).catch(() => {
        const storeUrl = alloStoreUrl(Platform.OS, {
          ios: ALLO_APP_STORE_URL,
          android: ALLO_PLAY_STORE_URL,
        });
        if (!storeUrl) {
          void openExternalLink(links.web);
          return;
        }
        showActionMenu({
          label: notInstalledLabel,
          groups: [
            [
              {
                label: t('allo.getApp', { defaultValue: 'Get Allo' }),
                icon: <RiDownloadLine size="lg" fill={theme.colors.text} />,
                onPress: () => {
                  Linking.openURL(storeUrl).catch((error: unknown) =>
                    logger.warn('Could not open the Allo store listing', { error }),
                  );
                },
              },
              {
                label: t('allo.openWeb', { defaultValue: 'Open Allo on the web' }),
                icon: <OxyEarth size="lg" fill={theme.colors.text} />,
                onPress: () => {
                  void openExternalLink(links.web);
                },
              },
            ],
          ],
        });
      });
    },
    [t, theme.colors.text, router],
  );
}
