# Mention's own profile (per-application profiles)

Oxy keeps one profile per person. Mention is an application with a **profile
surface**, so a person may give it its own **display name, avatar, bio and
links**; every other field (legal name, username) is Oxy's alone. Per field a
`source` of `oxy` shows the Oxy account's value and `app` shows Mention's, a
blank override falling back to Oxy's. The contract is the "Per-application profiles"
page of OxyHQ/oxy's identity docs and its ADR 0073; Mention's application id
there is `6a2f851751b784a86fd0e916`.

## One file touches Oxy

`packages/backend/src/services/accounts/oxyAppProfiles.ts`:

|       | Call                                     | As                                                                                                                     |
| ----- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Read  | `GET /app-profiles/self/users/:userId`   | Mention's own workload (service token)                                                                                 |
| Write | `PATCH /app-profiles/self/users/:userId` | Mention acting for the person (`X-Oxy-User-Id`, `oxy:app-profiles` in Oxy's registry, ADR 0066): no scopes, no consent |

The application is always the verified credential's, never an argument. Oxy's
refusals keep their code: `FIELD_NOT_SUPPORTED_FOR_APP` (400),
`APP_PROFILE_SCOPE_REQUIRED` and `NAME_VERIFIED_LOCKED` (403),
`APP_PROFILE_NOT_FOUND` (404), `APP_PROFILE_VERSION_CONFLICT` (409); a value
Oxy's validation refuses is `INVALID_APP_PROFILE` (400); anything else is a 502
that names nothing of Oxy's.

> `oxy.appProfiles` and `verifyEvent` are in OxyHQ/oxy#2607 but not in a
> published `@oxy.so/core` yet (7.81.1 is the newest). Until they are, this file
> speaks the HTTP contract through the SDK's generic requests and `webhook`
> falls back to `verify`. When they ship, bump `@oxy.so/core` and
> `@oxy.so/contracts` in `workspaces.catalog`, use `oxy.appProfiles.self.get` /
> `.actingFor(..).update` and the contract's schemas here, and drop the
> `verifyEvent` fallback in `oxyAccountEvents.ts`. Nothing else changes.

## Where it shows

- **Edit profile** (Settings → Edit profile → "On Mention"): `GET|PATCH
  /profile/app-profile` (`routes/appProfile.routes.ts`), always the signed-in
  account's. Each row says where its value comes from ("From your Oxy account" /
  "Set for Mention"); saving a field blank, or "Use your Oxy account's", sends
  `{ source: 'oxy' }`.
- **The app's profile page** (`/profile/by-handle`): `profileByHandle.ts` lays
  Mention's override over the Oxy default `/profiles/resolve` answers, for a
  local account only, once per cache fill; if Oxy cannot answer that read the
  Oxy default is served (fail-open).
- **The web page's first frame, OG and JSON-LD** (`/@handle`): the shell reads
  `GET /profiles/username/:username` as Mention's workload, which Oxy answers
  with Mention's effective profile. `schemaOrgProfileType` takes Oxy's
  `accountType` (`person` | `organization`, one more read made with the profile
  and cached with it) for the type of the page's entity; a remote account is
  always a `Person`, a publication page or a brand an `Organization`, and an
  account whose type Oxy could not say keeps reading its `kind`.
- **MCP**: the `update-profile` tool (`PATCH /profile/app-profile`), on the
  `social.profile.update` capability, for the connection's active account only
  (README, "Search, hashtags, profile"). A connection without the capability,
  every read-only one included, is refused with `insufficient_scope`.

## Staying fresh

Oxy tells Mention two ways, both ending in `evictCachedUser`
(`services/accounts/cachedUserEviction.ts`: user summary, profile by handle,
viewer languages, author visibility, the post pages' edge entries, and the SDK's
response caches of both Oxy clients):

1. The user-invalidation broadcast (`oxy:user:invalidate`), published on every
   profile write with the changed `fields` and **no application id** on purpose.
2. A signed `profile.updated` account event at `POST
   /webhooks/oxy/account-events`, sent only to an application holding the
   `profile:events` capability. It is a notice with the fields that changed, not
   values; the profile is re-read on the next look. The handler verifies with
   `verifyEvent`, answers 202 for a verified event type it does not know (a
   non-2xx is retried and finally dead-lettered), 401 for a token that does not
   verify, 503 when Oxy's key set is unreachable and 500 when the eviction
   failed. The profile page of the web shell is cached 5 minutes fresh
   (`webShellOgCache`, keyed by handle), so a web crawler may see an edit up to
   that late.

Oxy's overlay covers the public profile read (`/profiles/username/:username`),
not its batch user reads: posts' author names and avatars come from those, so
they show the Oxy account's name and photo until Oxy overlays them too.
