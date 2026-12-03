/**
 * The Oxy socket signal that a person's checkout or product access changed
 * (emitted to `user:<id>` when a payment provider webhook settles it).
 *
 * This is the wire value of `PRODUCT_ACCESS_CHANGED_EVENT` in
 * `@oxy.so/contracts/client`. It is held here until the contracts release that
 * exports it is in the workspace catalog; at that bump this file is replaced by
 * `export { PRODUCT_ACCESS_CHANGED_EVENT } from '@oxy.so/contracts/client'`, and
 * the test beside it keeps both spellings equal.
 */
export const PRODUCT_ACCESS_CHANGED_EVENT = 'product_access_changed';
