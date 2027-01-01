import { ChatDestination } from '@/components/chat/ChatDestination';
import { alloDirectLinks } from '@/lib/alloLinks';
import { useLocalSearchParams } from '@/lib/navigation/router';

export default function Conversation() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <ChatDestination links={alloDirectLinks(id)} />;
}
