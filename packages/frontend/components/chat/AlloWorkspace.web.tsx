import { router as rootRouter } from 'expo-router';
import { useCallback, type PropsWithChildren } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlloChatProvider,
  AlloInboxScreen,
  AlloConversationScreen,
  AlloComposeScreen,
  AlloChannelScreen,
  type AlloNavigate,
} from '@oxy.so/allo-sdk/react';
import { callLinks, channelHandle, validId } from '@oxy.so/allo-sdk/links';
import { useRouter, Redirect, useIsFocused } from '@/lib/navigation/router';
import { SEO } from '@/components/SEO';
import { openExternalLink } from '@/utils/openExternalLink';
import type { ChatTarget } from '@/lib/alloLinks';
import { chatHref } from '@/lib/chatNavigation';
import { ChatScreens } from './ChatDestination.web';

function clearDraft() {
  rootRouter.setParams({ text: undefined, to: undefined });
}
function screen(target: ChatTarget, focused: boolean) {
  const onDraftAccepted = focused ? clearDraft : undefined;
  switch (target.screen) {
    case 'inbox':
      return <AlloInboxScreen />;
    case 'compose':
      return (
        <AlloComposeScreen
          onDraftAccepted={onDraftAccepted}
          text={target.text}
          to={target.to}
          share={Boolean(target.text)}
        />
      );
    case 'conversation':
      return validId(target.id) ? (
        <AlloConversationScreen
          onDraftAccepted={onDraftAccepted}
          id={target.id}
          messageId={target.messageId}
          text={target.text}
        />
      ) : (
        <Redirect href="/chat" />
      );
    case 'channel': {
      const handle = channelHandle(target.handle);
      return handle ? (
        <AlloChannelScreen
          handle={handle}
          postId={validId(target.postId) ? target.postId : undefined}
          focused={focused}
        />
      ) : (
        <Redirect href="/chat" />
      );
    }
  }
}

function ChatView(target: ChatTarget) {
  return screen(target, useIsFocused());
}

function openCall(id: string, mode: 'voice' | 'video') {
  const links = callLinks(id, mode);
  if (links) void openExternalLink(links.web);
}

export default function AlloWorkspace({ children }: PropsWithChildren) {
  const router = useRouter();
  const { t, i18n } = useTranslation();
  const close = useCallback(() => router.replace('/'), [router]);
  const navigate = useCallback<AlloNavigate>(
    (target, mode = 'push') => {
      if (
        target.screen === 'calls' ||
        target.screen === 'settings' ||
        target.screen === 'channels'
      ) {
        void openExternalLink(`https://allo.you/${target.screen}`);
        return;
      }
      const href = chatHref(target);
      if (href) router[mode](href);
    },
    [router],
  );

  return (
    <AlloChatProvider
      deviceName="Mention Web"
      language={i18n.language}
      navigate={navigate}
      onClose={close}
      onCall={openCall}
    >
      <SEO title={t('sidebar.chat')} robots="noindex,nofollow" />
      <ChatScreens.Provider value={ChatView}>{children}</ChatScreens.Provider>
    </AlloChatProvider>
  );
}
