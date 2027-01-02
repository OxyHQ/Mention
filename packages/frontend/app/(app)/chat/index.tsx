import { ChatDestination } from '@/components/chat/ChatDestination';
import { useRoute } from 'expo-router';
import type { RouteProp } from 'expo-router/react-navigation';

// The route already decoded its query. Preserve literal escapes in shared URLs.
type ChatRoute = RouteProp<{ index: { compose?: string; text?: string; to?: string } | undefined }>;

export default function ChatInbox() {
  const { params, key } = useRoute<ChatRoute>();
  const { compose, text, to } = params ?? {};
  return compose === '1' ? (
    <ChatDestination key={key} screen="compose" text={text} to={to} />
  ) : (
    <ChatDestination screen="inbox" />
  );
}
