import { SectionSlot } from '@/lib/navigation/SectionSlot';
import { useRequestLiveFeatureRuntime } from '@/components/providers/LiveFeatureProviders';

export default function LiveRoomsLayout() {
  useRequestLiveFeatureRuntime();
  return <SectionSlot />;
}
