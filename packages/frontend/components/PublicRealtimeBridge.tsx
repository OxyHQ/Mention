import { useEffect } from 'react';
import { publicRealtimeService } from '@/services/publicRealtimeService';

/** Watch trends demand for both signed-in and signed-out readers. */
export function PublicRealtimeBridge() {
  useEffect(() => publicRealtimeService.watchTrendsDemand(), []);
  return null;
}
