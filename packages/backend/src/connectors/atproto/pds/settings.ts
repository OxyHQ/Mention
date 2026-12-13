/**
 * Mention's own PDS and the rollout of its Bluesky accounts
 * (docs/bluesky-native.md). Code constants, not configuration: hosts are fixed
 * like the AppView and PLC hosts, and the rollout moves by pull request.
 */

/** The PDS's public origin, the `atproto_pds` endpoint every DID names. */
export const PDS_PUBLIC_ORIGIN = 'https://pds.mention.org';

/**
 * Where Mention's backend reaches the PDS: its Cloud Map name inside the VPC.
 * Admin calls never leave the VPC; the public host closes them at the edge.
 */
export const PDS_INTERNAL_ORIGIN = 'http://pds.mention.internal.oxy.so:3000';

/**
 * The PDS's own handle domain, used only for the moment between creating an
 * account and moving it to `<label>.mention.earth` (the PDS limits handles on
 * its own domains to 18 characters and accepts a custom one only once the
 * account exists).
 */
export const PROVISIONAL_HANDLE_DOMAIN = 'pds.mention.org';

/**
 * The bulk launch. While false, only the enrollment script enrolls anyone (the
 * test user first). Set true by the launch pull request, after the privacy
 * policy, the toggle copy and Bluesky's raised host limits.
 */
export const ENROLL_EVERY_SHARING_ACCOUNT = false;
