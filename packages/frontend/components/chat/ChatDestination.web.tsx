import { createContext, use, type ReactElement } from 'react';
import type { ChatTarget } from '@/lib/alloLinks';
import { useIsFocused } from '@/lib/navigation/router';

type RenderChat = (target: ChatTarget, focused: boolean) => ReactElement;
export const ChatScreens = createContext<RenderChat | null>(null);

export function ChatDestination(target: ChatTarget) {
  const renderChat = use(ChatScreens);
  const focused = useIsFocused();
  if (!renderChat) throw new Error('Chat routes require ChatFrame');
  return renderChat(target, focused);
}
