import { SectionSlot } from '@/lib/navigation/SectionSlot';
import { ChatFrame } from '@/components/chat/ChatFrame';

export default function ChatLayout() {
  return <SectionSlot frame={ChatFrame} />;
}
