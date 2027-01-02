import { ChatDestination } from '@/components/chat/ChatDestination';
import { useRoute } from 'expo-router';
import type { RouteProp } from 'expo-router/react-navigation';

// The route already decoded its query. Preserve literal escapes in shared URLs.
type ChatRoute = RouteProp<{ '[id]': { id: string; messageId?: string; text?: string } }>;

export default function Conversation() {
  const {
    params: { id, messageId, text },
    key,
  } = useRoute<ChatRoute>();
  return (
    <ChatDestination key={key} screen="conversation" id={id} messageId={messageId} text={text} />
  );
}
