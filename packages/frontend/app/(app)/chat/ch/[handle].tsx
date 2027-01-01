import { ChatDestination } from '@/components/chat/ChatDestination';
import { alloChannelLinks } from '@/lib/alloLinks';
import { useLocalSearchParams } from '@/lib/navigation/router';

export default function Channel() {
  const { handle } = useLocalSearchParams<{ handle: string }>();
  return <ChatDestination links={alloChannelLinks(handle)} />;
}
