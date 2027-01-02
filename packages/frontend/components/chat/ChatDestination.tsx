import { useEffect, useRef } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Screen } from '@oxy.so/bloom/screen';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Button } from '@oxy.so/bloom/button';
import { OxySendPlaneFill } from '@oxy.so/bloom/icons/OxySendPlaneFill';
import { SEO } from '@/components/SEO';
import { useOpenInAllo } from '@/hooks/useOpenInAllo';
import { Redirect, useIsFocused, useRouter } from '@/lib/navigation/router';
import { chatLinks, type ChatTarget } from '@/lib/alloLinks';

/** Open an incoming Mention link once. Native Back from Allo can expose
 * this screen again, so leaving and retrying must remain explicit actions. */
export function ChatDestination(target: ChatTarget) {
  const links = chatLinks(target);
  const router = useRouter();
  const { t } = useTranslation();
  const open = useOpenInAllo();
  const focused = useIsFocused();
  const opened = useRef<string | undefined>(undefined);
  const label = t('allo.open');
  useEffect(() => {
    if (!focused || !links || opened.current === links.web) return;
    opened.current = links.web;
    open(links, label, 'replace');
  }, [focused, label, links, open]);
  if (!links) return <Redirect href="/" />;
  const title = t('sidebar.chat');
  return (
    <Screen
      testID="chat-destination"
      header={
        <PageHeader
          title={title}
          onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))}
        />
      }
    >
      <SEO title={title} robots="noindex,nofollow" />
      <View className="flex-1 items-center justify-center p-4">
        <Button leadingIcon={OxySendPlaneFill} onPress={() => open(links, label)}>
          {label}
        </Button>
      </View>
    </Screen>
  );
}
