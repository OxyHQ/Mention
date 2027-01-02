import { createContext, use, type ComponentType } from 'react';
import type { ChatTarget } from '@/lib/alloLinks';

export const ChatScreens = createContext<ComponentType<ChatTarget> | null>(null);

export function ChatDestination(target: ChatTarget) {
  const Screen = use(ChatScreens);
  if (!Screen) throw new Error('Chat routes require ChatFrame');
  return <Screen {...target} />;
}
