import { ChatDestination } from '@/components/chat/ChatDestination';
import { alloInbox } from '@/lib/alloLinks';

export default function ChatInbox() {
  return <ChatDestination links={alloInbox} />;
}
