import { useEffect } from 'react';
import { reportProfileVisit } from '@/lib/trafficReporter';

/**
 * Report one anonymous visit when a local profile's page resolves to an account
 * (#2371). Skipped for the viewer's own profile and for remote (federated)
 * profiles; whether anything is sent at all is decided by analytics consent
 * inside the reporter.
 */
export function useReportProfileVisit(
  profileId: string | undefined,
  options: { isOwnProfile: boolean; isFederated: boolean },
): void {
  const skip = options.isOwnProfile || options.isFederated;
  useEffect(() => {
    if (profileId && !skip) reportProfileVisit(profileId);
  }, [profileId, skip]);
}
