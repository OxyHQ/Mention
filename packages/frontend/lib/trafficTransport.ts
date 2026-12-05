import { setTrafficTransport } from '@/lib/trafficReporter';
import { authenticatedClient } from '@/utils/api';

/**
 * Connects the traffic reporter (`lib/trafficReporter.ts`) to
 * `POST /statistics/events`. Called once at boot from the root layout. Signed in
 * or not: the linked client sends the session when there is one, and the route
 * accepts both.
 */
export function installTrafficTransport(): void {
  setTrafficTransport(async (batch) => {
    await authenticatedClient.post('/statistics/events', batch);
  });
}
