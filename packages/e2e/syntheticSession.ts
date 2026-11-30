/**
 * The network boundary every synthetic signed-in session needs.
 *
 * A fixture that seeds `oxy.auth.token.v1` hands the app a bearer for a session
 * that does not exist (`notification-fixture`, `draft-fixture`, ...). Any request
 * carrying it that reaches the real API makes production Mention validate it
 * against production Oxy (`GET /session/validate-header/<sessionId>`, or the
 * supervised `/safety/service/session` lane for a socket), which can only fail.
 * Before this boundary existed that was ~1,550 failed Oxy calls a day from the
 * gate alone (2026-11-30, `oxy_call_duration_ms` by route).
 *
 * Two gaps let it through, and this module closes both:
 *
 *  1. `context.route` never sees WebSockets. Without a WebSocket route nothing
 *     stops the app's socket.io client (`transports: ['websocket', 'polling']`)
 *     from opening the real `wss://` API with the synthetic bearer in its
 *     handshake.
 *  2. Removing the routes while a page is still alive. `context.unrouteAll`
 *     leaves the page running, and whatever it does next (a refetch, a poll,
 *     a request already waiting for its route handler, a navigation) goes to
 *     the real network with the session still in its storage. `closePages`
 *     stops the page first; `fixtures.ts` does that on every teardown.
 *
 * `syntheticSession.test.mjs` fails the package lint when a file under the
 * gate's config seeds a session token without calling `guardSyntheticSession`.
 */
import type { BrowserContext } from '@playwright/test';

/**
 * Call before the first page loads in any context that holds a synthetic
 * session. Every WebSocket the page opens is closed locally, so the app falls
 * back to HTTP polling, which the fixture's own `context.route` answers.
 *
 * A test that wants realtime events still installs its own handler: a later
 * `context.routeWebSocket` and any `page.routeWebSocket` take precedence over
 * this one.
 */
export async function guardSyntheticSession(context: BrowserContext): Promise<void> {
  await context.routeWebSocket(
    () => true,
    (socket) => void socket.close(),
  );
}

/**
 * Close every page of `context`, so no script is left running to issue a
 * request. Call it before removing routes, never after.
 */
export async function closePages(context: BrowserContext): Promise<void> {
  await Promise.all(context.pages().map((page) => page.close()));
}
