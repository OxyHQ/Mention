import { ChatDestination } from '@/components/chat/ChatDestination';
import { useLocalSearchParams } from '@/lib/navigation/router';

export default function Channel() {
  const { handle, postId } = useLocalSearchParams<{ handle: string; postId?: string }>();
  return <ChatDestination screen="channel" handle={handle} postId={postId} />;
}
