/**
 * The two documents that let the native apps own `https://mention.earth/...`
 * links: Android App Links (`/.well-known/assetlinks.json`) and iOS Universal
 * Links (`/.well-known/apple-app-site-association`). Also Stripe's Apple Pay
 * domain-association file (`applePayDomainAssociation.ts`), for Apple Pay in
 * Peable's sheet on the web.
 *
 * They are served HERE, by the backend, because `mention.earth` resolves to this
 * process and `/.well-known/*` is the backend's namespace (docs/AWS_DEPLOYMENT.md).
 * Before this router existed nothing claimed these two paths, so they fell through
 * to the apex proxy and the shell Worker answered with its SPA fallback:
 * `200 text/html`, which neither Android nor iOS accepts, and every Mention link
 * opened in the browser. `app.ts` now also ends `/.well-known` with a 404, so a
 * missing document can never again masquerade as the SPA.
 *
 * Both verifiers require the document at exactly this path, with no redirect and
 * a JSON body. `__tests__/appAssociation.test.ts` pins the native app's id to
 * `packages/frontend/bloom.json`, so renaming the app cannot silently break
 * verification.
 */
import express from 'express';
import { config } from '../config';
import { APPLE_PAY_DOMAIN_ASSOCIATION } from './applePayDomainAssociation';

/** `android.package` / `ios.bundleIdentifier` of the production app. */
export const MENTION_APP_ID = 'earth.mention.app';

/**
 * The native Mention (Bloom → Kotlin/Compose, no React Native): its Play
 * listing and the app that replaces `earth.mention.app`. It is signed with the
 * same Oxy ecosystem key (Play App Signing uses that key too), so it shares
 * {@link ANDROID_SIGNING_CERT_SHA256}. Its dev variant (`org.mention.app.dev`)
 * is debug-signed and deliberately not listed.
 */
export const MENTION_NATIVE_APP_ID = 'org.mention.app';

/** The native Mention's Play listing: where the one "get the app" link sends an Android phone. */
export const MENTION_PLAY_STORE_URL = `https://play.google.com/store/apps/details?id=${MENTION_NATIVE_APP_ID}`;

/**
 * Where `/app`, the one "get the app" link (the QR of "Scan to get the app" on
 * the web, BloomUI's `GetTheAppQR`), sends a reader, by the device asking: an
 * Android phone to the Play listing; anything else (an iPhone, whose app is not
 * out yet, a computer) to the web app's home, the landing a signed-out reader
 * sees. No query, no UTM: the address is the link.
 */
export function getTheAppDestination(userAgent: string | undefined, webOrigin: string): string {
  if (/\bAndroid\b/i.test(userAgent ?? '')) return MENTION_PLAY_STORE_URL;
  return new URL('/', webOrigin).toString();
}

/**
 * `GET /app`: a 302 to {@link getTheAppDestination}. It depends on the reader's
 * device, so nothing keeps it (`no-store`, `Vary: User-Agent`): the edge Worker
 * relays it as the origin's answer for the page. The installed app opens the
 * same address as its home (`redirects` in `packages/frontend/bloom.json`).
 */
export function getTheAppHandler(webOrigin: string): express.RequestHandler {
  return (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'User-Agent');
    res.redirect(302, getTheAppDestination(req.get('user-agent'), webOrigin));
  };
}

/** Every Android package that may own Mention's https links, in order. */
export const ANDROID_APP_IDS = [MENTION_APP_ID, MENTION_NATIVE_APP_ID] as const;

/**
 * SHA-256 fingerprints of every certificate a production Android build of
 * Mention can be signed with.
 *
 * - The Oxy ecosystem release key (`CN=Oxy, OU=Oxy Ecosystem`, alias `oxy`,
 *   `~/.config/oxy/oxy-ecosystem-release.keystore`). Every Oxy app MUST be
 *   signed with it, since the signature-level so.oxy.permission.* permissions
 *   that reach Commons are granted only to the same certificate
 *   (`@oxy.so/services/plugins/withOxySharedPermissions` signs every release
 *   with it and fails the build otherwise), so it is both the upload key and the
 *   key a directly-installed release APK carries. It is also Google Play's
 *   app-signing key for `org.mention.app` (Play Console -> App integrity, read
 *   by the owner 2026-12-11), so a copy installed from Play carries it too and
 *   ANDROID_APP_SIGNING_SHA256 stays empty: it is only for a Play app-signing
 *   key that is not this one.
 *
 * NOT listed, deliberately:
 *
 * - `FA:C6:17:45:...:3B:9C`, the React Native template DEBUG keystore
 *   (`CN=Android Debug`, password `android`). Its private key ships inside
 *   countless npm packages, so trusting it would let anyone sign an
 *   `earth.mention.app` that owns our links. A build made without the
 *   `OXY_UPLOAD_*` Gradle properties falls back to that key and will never
 *   verify, by design.
 */
export const ANDROID_SIGNING_CERT_SHA256 = [
  'B8:AB:37:46:46:6C:E4:56:9D:7A:6A:0F:FA:1E:ED:91:BC:37:51:74:D5:03:61:39:87:CA:09:CB:33:D6:A5:8D',
] as const;

/**
 * Paths an iOS Universal Link may open in the app, first match wins. The
 * exclusions are the backend's own non-app surfaces on the apex (federation,
 * bridges, media, OAuth handshakes a browser must complete); everything else on
 * `mention.earth` is an app route, the same set the Android `autoVerify` intent
 * filter claims.
 */
export const APPLE_APP_LINK_COMPONENTS = [
  { '/': '/.well-known/*', exclude: true },
  { '/': '/ap/*', exclude: true },
  { '/': '/ap-bridge/*', exclude: true },
  { '/': '/xrpc/*', exclude: true },
  { '/': '/nodeinfo/*', exclude: true },
  { '/': '/media/*', exclude: true },
  { '/': '/mcp/*', exclude: true },
  { '/': '/oauth/*', exclude: true },
  { '/': '/*' },
] as const;

export function buildAssetLinks(
  additionalFingerprints: readonly string[] = config.appAssociation.androidSigningCertSha256,
) {
  const sha256_cert_fingerprints = [
    ...new Set([...ANDROID_SIGNING_CERT_SHA256, ...additionalFingerprints]),
  ];
  return ANDROID_APP_IDS.map((package_name) => ({
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name, sha256_cert_fingerprints },
  }));
}

export function buildAppleAppSiteAssociation(
  teamId: string | null = config.appAssociation.appleTeamId,
) {
  if (!teamId) return null;
  return {
    applinks: {
      details: [
        {
          appIDs: [`${teamId}.${MENTION_APP_ID}`],
          components: APPLE_APP_LINK_COMPONENTS,
        },
      ],
    },
  };
}

/** Verifiers re-fetch on their own schedule; an hour keeps a key rotation quick. */
const CACHE_CONTROL = 'public, max-age=3600';

export function createAppAssociationRouter(
  teamId: string | null = config.appAssociation.appleTeamId,
): express.Router {
  const router = express.Router();
  const assetLinks = buildAssetLinks();
  const aasa = buildAppleAppSiteAssociation(teamId);

  router.get('/.well-known/assetlinks.json', (_req, res) => {
    res.setHeader('Cache-Control', CACHE_CONTROL);
    res.json(assetLinks);
  });

  router.get('/.well-known/apple-app-site-association', (_req, res) => {
    if (!aasa) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.setHeader('Cache-Control', CACHE_CONTROL);
    res.json(aasa);
  });

  // Apple Pay on the web (Peable's sheet, Mention Plus): Stripe's file, as is.
  router.get('/.well-known/apple-developer-merchantid-domain-association', (_req, res) => {
    res.setHeader('Cache-Control', CACHE_CONTROL);
    res.type('text/plain').send(APPLE_PAY_DOMAIN_ASSOCIATION);
  });

  return router;
}

/**
 * Terminal handler for `/.well-known`. Mounted after every router that serves a
 * well-known document, so an unknown one is a JSON 404 rather than a fall
 * through to the apex SPA proxy, which answers `200 text/html` for any path.
 */
export const wellKnownNotFound: express.RequestHandler = (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(404).json({ error: 'Not found' });
};
