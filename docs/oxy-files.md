# Oxy Files: who owns a file, who uses it, when it goes away

Mention's side of Oxy's ADR 0043, _Who owns a file, who uses it, and when it
goes away_ (in the Oxy repository's `docs/adr/`).
Oxy owns every file; Mention says which ones it USES, owns the files no person
owns (the GIF library, report evidence), and reacts when Oxy takes a file away.

The code is `packages/backend/src/db/oxyFiles/` and
`packages/backend/src/services/media/oxyFiles/`; the schema is
`packages/backend/src/db/schema/oxyFiles.ts` and migration
`0077_oxy_file_references`.

## Who owns what

| Files                                                                 | Owner in Oxy                         | Lifecycle                                                                                                     |
| --------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| A person's post media, banner, resume (uploaded or imported for them) | the person's account                 | never deleted behind their back; _not in use_ when no app references it                                       |
| Media re-hosted from a federated post                                 | the federated actor's Oxy account    | Mention deletes it explicitly when the post is deleted at its source (`federated_media_deletions`)            |
| The GIF library (`gifs.storage = 'application'`)                      | the Mention application              | collected by Oxy 24 h after its last reference, purged after 30 days in trash                                 |
| Report evidence copies (`moderation_report_evidence_files`)           | the Mention application (`unlisted`) | same; CrowdSource references them as its `case` too                                                           |
| The federated media cache (`federated_media_cache`)                   | Oxy's platform cache namespace       | evicted by Mention's eviction job; never referenced; Oxy removes only the files Mention does not hold (below) |

## Entity types

Every use Mention registers is an Oxy file reference `(fileId, entityType,
entityId)`. The registry is `db/oxyFiles/fileReferenceEntities.ts`; each entry
is marked by a trigger on its table and answers "is this pair in use".

| Oxy entity type       | entityId                                     | The file                                             | In use while                                                               |
| --------------------- | -------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------- |
| `post.00` … `post.31` | `posts.id`                                   | `post_media.media_id`, `post_variant_media.media_id` | the post (or a language variant's override) shows it; withheld items count |
| `gif`                 | `gifs.id`                                    | `gifs.mp4_file_id`, `gifs.preview_file_id`           | the library row exists                                                     |
| `profile_banner`      | Oxy account id (`user_settings.oxy_user_id`) | `user_settings.profile_header_image`                 | it is the account's banner                                                 |
| `video_poster`        | the video's Oxy file id                      | `federated_media_posters.poster_file_id`             | a post shows the video                                                     |
| `job_application`     | `mention_job_applications.id`                | `mention_job_applications.resume_file_id`            | it is the application's resume                                             |
| `moderation_report`   | `reports.id`                                 | `moderation_report_evidence_files.evidence_file_id`  | the report exists                                                          |
| `membership_media`    | `membership_media.id`                        | `membership_media.file_id`                           | the private upload record exists, including before attachment              |

`post` is sent as 32 entity types because Oxy reconciles at most 500,000 pairs
per entity type and session; the shard is the first byte of the MD5 of the post
id modulo 32, computed identically in TypeScript and SQL (`shardOf`,
`shardSql`). A shard nearing the cap fails its reconciliation loudly: raise
`POST_REFERENCE_SHARDS` (a change of entity type names — reconcile the old
names empty afterwards).

Not referenced: a federated item the cache never re-hosted (its id is a URL), a
client temp id, and the federated media cache's own files.

## How references follow the data

1. **Triggers mark** (migration 0077). An insert, delete or id change on any
   table above calls `mention_mark_file_reference(file, type, entity)`, which
   upserts a dirty row in `oxy_file_reference_sync` in the writing transaction.
   That covers every path, including `ON DELETE CASCADE` from `posts` (account
   erasure, channel deletion, scripts). A variant's media is marked by the
   variant's BEFORE DELETE trigger, while it can still be read.
2. **The drain decides** (`services/media/oxyFiles/fileReferenceSync.ts`, periodic
   queue every 30 s, `oxy-files:reference-sync`). For each due pair it asks
   the registry whether it is in use now and sends Oxy only the difference from
   what Oxy was last told (`synced_op`): `references.add` / `remove`, 100 per
   call. A mark landing mid-call bumps `generation` and the row is decided
   again. Oxy's `not_found` to an add is `refused` (a person's private file,
   or a gone one). Failures back off (1 min doubling to 6 h); a pair with 10+
   attempts raises `oxy_file_reference_stuck` and an error log. Settled rows
   expire after 7 days.
3. **The nightly reconciliation** (`fileReferenceReconciliation.ts`, leader,
   02:00–06:00 UTC, history in `oxy_file_reference_reconciliations`) sends every
   entity type's whole inventory with `references.reconcile`. A pair whose use
   ended while the inventory was being read is re-added by the commit, so after
   an applied commit every removal answered since the read began is sent again,
   and a federated deletion Oxy kept as `in_use` for those files is re-opened.
   Every reconciliation request counts toward Oxy's 240 a minute per
   application, and the SDK sends a session's pages back to back, so the
   inventory is handed to it as a paced stream (a 500 ms pause between pages);
   an entity type Oxy still answers 429 is tried again after a minute.
   `.github/workflows/run-file-reference-reconciliation.yml`
   (`scripts/reconcileOxyFileReferences.ts`, `mode: dry_run` first) runs the
   same function on demand; the scheduler counts it as that night's run.

### Federated media deletion

A re-hosted file belongs to the federated actor's account, and Oxy refuses to
delete an account's file another application references (`in_use`). So the
deletion drain (`services/media/mediaCache/federatedMediaDeletion.ts`) still decides
"does Mention show it" locally, under the locks the post insert takes (Oxy's
references trail the database by the drain, so they cannot stand in for that
check), and then calls `clearFileReferencesBeforeDelete`: every pair of the file
not certainly removed is sent to Oxy from the current data, and the delete is
asked for only once all are. Otherwise it is retried.

## File events

`POST /webhooks/oxy/files` (`routes/oxyFileEvents.routes.ts`), mounted before
`express.json()` (an HMAC over the raw body is the authentication,
`verifyFileEventSignature`). The endpoint challenge is echoed even without a
secret; events are refused with 503 until `OXY_FILES_WEBHOOK_SECRET` is set (Oxy
retries). `services/media/oxyFiles/fileEvents.ts` applies each event in one
transaction, deduped on its id, ordered by `occurredAt`, audited in
`oxy_file_events`:

| File state after the change    | Mention                                                                                             |
| ------------------------------ | --------------------------------------------------------------------------------------------------- |
| `deleted`                      | withholds it (`deleted`, terminal); removes GIF rows using it; clears banners and resumes naming it |
| `blocked` (a takedown)         | withholds it (`blocked`); removes GIF rows; clears banners and resumes                              |
| `trash`                        | withholds it (`trashed`); for Mention's OWN file, re-sends its GIF references, which restores it    |
| `active` + `private`           | withholds it (`private`)                                                                            |
| `active` + `public`/`unlisted` | serves it again                                                                                     |

Withholding (`oxy_file_states.withheld`, copied onto `post_media.withheld` and
`post_variant_media.withheld`, and onto every new row by trigger) keeps the row
and its reference, so `file.unblocked` / `file.restored` still reach Mention.
DTOs (`resolveMediaItems`), ActivityPub attachments and the Videos
lane drop withheld items.

### The cache holders query

The federated media cache's files (`__federation_media_cache__`) carry no
references, so Oxy cannot see who uses them. Its retention removes one only when
Mention says it does not hold it: a synchronous `oxy-event-type:
files.holders_query` to the same endpoint, signed like a file event, with 1 to
2,000 `fileIds` in the `__federation_media_cache__` namespace, answered 200
`{"held": [...]}` (`services/media/oxyFiles/fileHoldersQuery.ts`). Anything else
(non-2xx, malformed, over 5 s) makes Oxy keep every id. Oxy has no TTL of its
own: cache idleness is Mention's (`last_accessed_at` and the eviction job).

"Held" is `db/federation/mediaCacheHolders.ts`: a `federated_media_cache` row
that is not `evicted` (its `oxy_file_id` or `poster_file_id`), plus every entity
type above (`filesInUse`). Oxy keeps one cache file per content hash, so two
entries (or an entry and a GIF) can share one; every cache delete therefore goes
through `services/media/mediaCache/cacheFileGuard.ts`. The deleter (eviction,
the worker's cleanup, the blocked-domain purge) runs one transaction per entry:
the per-file advisory lock (`federated-media:<id>`, the lock the post insert and
the banner write already take), the holders lookup minus its own rows, the Oxy
delete while the lock is held, its own row change, commit. The recorder takes
the same lock, checks that Oxy still has the file (`metadataByIds`), and only
then marks the entry `cached`. So no record can start holding a file between the
lookup and its delete, and an evicted entry always releases its file: deleted,
or left with the other record that holds it. A row left `evicted` while its file
survives is an orphan nothing holds, which Oxy collects.

The eviction job's pace is configured (`FEDERATION_MEDIA_CACHE_EVICTION_*` in
`config/index.ts`: 500 entries a run, every 10 minutes, 120 deletes a minute,
off switch `FEDERATION_MEDIA_CACHE_EVICTION_ENABLED`).

## The GIF library

New imports: `importAppFile(klipyUrl, { visibility: 'public' })` — Oxy fetches
and dedupes by URL; a Klipy mp4 served as `application/octet-stream` (Oxy's 415)
is downloaded and uploaded with `uploadAppFile` declaring `video/mp4`. Only
Klipy hosts are imported. The `gifs` row's insert marks both files (`gif`).

Rows from before (`storage = 'federation_cache'`, also the column default, so a
row the previous image writes during the deploy is classified right) are moved
by `scripts/migrateGifLibraryToApplicationFiles.ts`
(run as an ECS one-shot task on the live backend image, dry run first): Oxy imports
each file from its own CDN as an application file, 25 GIFs per
`importAppFiles` batch (one request of Oxy's 30 imports a minute per
application, which the live picker shares; batches are 10 s apart and one
answered 429 is sent again after a minute); one transaction points the
row and every post at the new ids and records the old id in
`gif_cache_file_retirements`; the old cache file is then deleted unless the
federated media cache holds the same bytes (`kept`). The post insert maps a
retired id to its replacement, so a client that fetched a GIF before the move
cannot write a dangling one.

## Media from a URL

`POST /posts/intent-media` with `{ url }` (compose intents, the MCP
`upload-media-from-url` tool) no longer fetches anything itself: Oxy imports the
URL into the requesting person's own files (`importUserMedia`, public, Oxy's
SSRF-safe fetcher — https only), and the same URL imported again answers the
same file. Inline `base64` bytes are still uploaded as before.

## A video still being processed

A native video's media item carries `hlsUrl` once Oxy stamps `hlsReadyAt`. Until
then, while its post is younger than the media-metadata enrich job's retry window
(`MEDIA_HLS_PROCESSING_WINDOW_MS`, derived from the job's attempts and backoff in
`queue/constants.ts`), it carries `processing: true` instead; past the window it
carries neither, which means it has no ladder. Clients show "Processing…" and
re-read `GET /posts/:id` until `processing` is gone. The flag is computed at
hydration, never stored, and the enrich job evicts the post detail cache when
it stamps the ladder, so the next read sees it.

## Following Oxy's media changes

Oxy publishes a video's ladder rung by rung, lowest first, and each rung moves
`hlsReadyAt`. `services/media/mediaChangeSync.ts` runs every minute on the
periodic queue: it reads `oxy.assets.mediaChanges()` (the files Mention owns or
references whose ladder, poster, captions or video probe changed), re-reads those
files and writes them onto every post that shows them
(`services/media/videoMetadataRefresh.ts`). Its cursor (`media-changes` in
`oxy_account_event_cursors`) moves only past pages whose facts were read. A file
is listed again when Mention first references it, so a ladder published before
the reference is not missed. `refresh_videos` below is the backstop, and uses the
same refresh.

`size_bytes` (32-bit) is being replaced by `byte_size`, because a film's original
passes 2 GiB. Reads fall back to the old column until
`backfillMediaByteSize` has copied it; nothing writes it. A value a column cannot
hold fails only its own row, which is logged.

## Captions and custom posters

A video's caption tracks and the poster its owner chose live on the Oxy file
(oxy `/assets/:id/captions`, `/assets/:id/poster`). Oxy's `POST
/assets/service/by-ids` reports them as `captions` and `posterRevision`, and the
media enrichment (`MediaMetadataService`) carries them:

- Tracks go to `oxy_file_captions`, keyed by the file, so every post that shows
  the video, and every edit of it, shows the same tracks. A file's set is
  replaced only from an Oxy answer for it; an answer with none clears tracks
  that were stored. The post read loads them with the post's other child rows.
- `posterRevision` goes to `post_media.poster_revision` (and the variant
  table's), like `hls_ready_at`.
- The resolver serves `captions: [{ lang, label, auto, url }]`, each URL at the
  revision Oxy stored the track at, and adds the poster revision to the video's
  `thumbUrl` and `posterUrl`. Neither revision is on the wire.

Mention reads them when a post is created or edited and on the enrichment
retries. A change made on Oxy after that reaches a post the next time its media
is enriched.

## Refresh metadata after repairing video renditions

Finish Oxy's rendition repair first: the original's display dimensions and
`hlsReadyAt` must describe the validated replacement ladder, and the resolver
cache must have been purged. Mention then copies that authoritative metadata
onto its existing references; it does not probe media during feed hydration.

Run `backfillMediaMetadata` as an ECS one-shot task on the live backend image
with `--file-id` set to the repaired Oxy video id and `--dry-run`. Review the
post counts, then run it again without `--dry-run` and with
`--confirm=backfillMediaMetadata`.

The equivalent script preview is:

```bash
bun packages/backend/dist/src/scripts/backfillMediaMetadata.js --dry-run --file-id 01a16684-e7ee-7213-8bca-051c9cabce02
```

A targeted refresh includes both `post_media` and language overrides in
`post_variant_media`, even when their old dimensions are valid. It preserves
row identity, text, alt text and authorship; an edit replacing a row or its
file during the lookup is not overwritten. Counters count posts, so multiple
references in one post count once. Repeating the run reports unchanged posts
as skipped. Missing or failed Oxy lookups count as unresolved and produce exit
code 75; they are not reported as successfully repaired.

### Reconcile a video repair backlog

Set `refresh_videos=true` in the same workflow to refresh complete references
across both media tables. `limit_files` bounds distinct video files per pass
(default 1000). A run with no `after_file_id` goes on where the last one stopped
(`video-reconciliation` in `oxy_account_event_cursors`) and wraps at the end, so
repeated bounded runs cover every file however many there are. A dry run neither
reads nor moves that position.
The command is included in the normal production runtime image:

```bash
bun packages/backend/dist/src/scripts/backfillMediaMetadata.js --refresh-videos --dry-run --limit-files 100000
```

Manual and scheduled bulk runs share a PostgreSQL advisory lock. A concurrent
invocation logs `alreadyRunning=true` and exits without scanning or writing. The
lock is released in `finally`, or by PostgreSQL when the task connection closes.
The workflow and scheduled task must also enforce their runtime deadline.

A confirmed write uses the existing `--confirm=backfillMediaMetadata`
guard and omits `--dry-run`. The scanner deduplicates file IDs, requests at most
100 files from Oxy at once, and updates only changed intrinsic metadata and
`hlsReadyAt`. Federated audio intentionally stored with Mention's video fallback
is excluded only when Oxy's authoritative MIME is audio; `excludedAudio` counts
these files separately from unchanged videos. Their rows and playback type remain
untouched. Missing assets and incomplete video metadata still count as unresolved;
an absent or unrecognized MIME never excludes a reference by itself. Row/file
identity guards protect concurrent edits; a newer stored readiness stamp is never replaced by an older source response. Changed post
detail caches are invalidated after the transaction commits.

Oxy can explicitly reject a known malformed legacy HLS generation through
`hlsRejectedReadyAt`. Reconciliation clears only that file's observed stored
`hlsReadyAt` at or before the rejected generation, leaving every other column intact; playback then uses the original
URL. Newer generations are retained. Missing readiness or an unknown source is never
interpreted as rejection.
Ingestion applies the same explicit generation rule, and all existing-row
metadata writers compare the captured row, file and readiness stamp before
writing, so an older concurrent lookup cannot restore a cleared generation or
overwrite a repaired one. A later successful generation restores normal HLS
selection through the next scheduled pass.

Every committed batch logs a durable checkpoint. Resume a bounded or interrupted
run by running again, or retry from a known point with `--after-file-id` /
workflow `after_file_id` set to `resumeAfterFileId`. Do not use `scannedThroughFileId`
when a lookup is unresolved: the resume cursor deliberately stays before the
first unresolved file. Exit 75 means the file limit or unresolved sources left
work outstanding. Dry-run checkpoints describe the preview, not applied work.

Oxy repairs asynchronously. `--passes` (1–10) repeats completed scans from the
beginning, with `--pass-delay-seconds` (0–600, default 60) between them, even if
the preceding scan was unchanged. A pass stopped by its file limit returns its
cursor instead of repeatedly scanning the same prefix. For a repair lasting
hours or days, run bounded full passes periodically from the live service's
runtime revision; the workflow also supports manual recovery without one build
per file. A 100000-file pass makes at most 1000 Oxy batch requests, plus bounded
keyset queries and writes. Its duration depends on source and database latency.

A successful scan only means the references match the metadata currently
published by Oxy. It does not mean Oxy has finished repairing every ladder.
Run and verify a final complete pass after the upstream repair inventory settles.

## Backfill missing media facts

Dispatch `run-media-metadata-backfill.yml` (Actions, from `main`; its
`OPERATORS` list authorizes the dispatcher). `mode: dry_run` reads only;
`mode: apply` writes and asks for the phrase `BACKFILL MEDIA METADATA`. It runs
the sweep as an ECS one-shot on the live service's task definition with the
workflow's image.

The sweep visits posts with a media row still missing one of Oxy's facts: width
and height, and for a video its duration, byte size (`size_bytes`), audio track
(`has_audio`) and HLS stamp. It asks Oxy once per page (`by-ids` in chunks of
100, retried with backoff), writes only the facts Oxy answered, and invalidates
the changed posts' detail caches. A filled row leaves the candidate set, and
a remote URL Oxy never mirrored is never one (it has no source). The workflow
gives the sweep a 3000 s budget: it stops after the page that crosses it and
prints `resumeAfterTime` (the creation time of the last post it read; post ids
are redacted from logs); dispatch again with `after_time` set to it to go on
(exit 75 says there is more).

Its `[backfillMediaMetadata] complete` line reports posts `updated`, `skipped`,
`unresolved` (Oxy could not answer: exit 75, re-run), `remoteOnly` (federated
media Oxy never mirrored, which has no source to ask), and `filled`, per fact,
the media items that gained it (`dimensions`, `durationSec`, `sizeBytes`,
`hasAudio`, and `noAudio`, the videos Oxy found silent, which the GIF-like rule
keeps out of every Videos lane). A dry run reports what a write would fill.

`remote_from_cache: true` fills remote-URL videos instead: a video whose id
is its remote URL keeps it, but when the proxy's cache-on-access copied its
bytes to an Oxy file (`federated_media_cache`, state `cached`), Oxy probed the
copy, and its width, height, duration, size and audio track are copied onto the
row. No remote server is fetched. Same budget, `resumeAfterTime` and counts.

`refresh_videos: true` runs the reconciliation instead (`--refresh-videos`,
bounded by `limit_files`), the job of the hourly scheduled run.

## Configuration

| Variable                                 | Default | Meaning                                                               |
| ---------------------------------------- | ------- | --------------------------------------------------------------------- |
| `OXY_FILES_WEBHOOK_SECRET` / `_PREVIOUS` | unset   | the file-events signing secret Oxy returned when the endpoint was set |

There is no switch for references or their reconciliation: the drain always
runs and the nightly reconciliation always applies (an application file nobody
references is collected by Oxy). To see what a run would change first, dispatch
`run-file-reference-reconciliation.yml` with `mode: dry_run`.

## Rollout

1. Oxy API with ADR 0043 stages 1–4b deployed (report evidence is adopted
   through stage 4b's `adoptAppFile`); `@oxy.so/contracts` 4.24.0,
   `@oxy.so/core` 4.21.0 and `@oxy.so/services` 11.12.0 published (the stage 4c
   SDK). Nothing here calls a stage 4c endpoint, so Mention deploys whether or
   not the 4c API is out.
2. Staff grant the Mention application `files:app:write` and
   `files:references:write` (staff-only for a `first_party` application).
3. Deploy Mention. References start draining; the reconciliation runs and
   applies nightly.
4. Read a dry run (`run-file-reference-reconciliation.yml` with
   `mode: dry_run`), then make the first applied run (the same workflow,
   `mode: apply`) rather than wait for the night. The first applied run is how
   existing posts, banners and GIFs enter Oxy's model — it must run before Oxy
   switches its lifecycle sweep to `enforce`, or the GIF library reads as unused.
   Done 2026-10-20: 419,548 references added, 0 removed, 552 refused.
5. Run the GIF library migration (dry run, then apply).
6. Set the file-events endpoint (console → Webhooks → File events,
   `https://api.mention.earth/webhooks/oxy/files`), store the returned secret in
   SSM `/oxy/mention/OXY_FILES_WEBHOOK_SECRET`, then bind it in both deploy
   workflows' `TASK_SECRET_OVERRIDES_JSON` (a parameter must exist before it is
   named there, and it can only exist after the endpoint answered the
   challenge — which needs step 3).

## Protected community files

Membership uploads use `uploadAppFile` with the original foreground requester.
Mention owns this protected copy; local authorship remains with the member. Oxy
denies personal sessions access to private application files, including guardians
and approved contacts of supervised authors. A personal private file is unsuitable:
its supervised-owner contact policy can outlive or bypass community membership.
Uploads require `private` visibility, including deduplicated uploads. Public GIF
imports reject private dedup results and never change their visibility. Their durable references are
registered through the same outbox, reconciliation and deletion triggers (0098),
without impersonating the uploader.
Deleting a community, channel or account removes its media records and dirties
those references in the same transaction.

Unattached upload drafts become eligible for expiry after 24 hours. The apply-mode
nightly reference reconciliation deletes them in 500-row batches before inventory,
rechecking `content_id IS NULL` after concurrent row locks. Dry runs do not delete
drafts. Fresh and attached records survive, including another community using
the same application file. Deletion only dirties the removed references; Oxy
retains responsibility for unused-file trash and collection.

Membership reads interpret `oxy_file_states` independently of public-post
withholding: an active **private** file is valid here. A deletion or a change to
public/unlisted visibility removes it from protected content responses and denies
new downloads; ordered callbacks prevent an older private event reopening access.
The linked-download API must also return current `visibility: private` before a
URL is exposed. A missing visibility field during an older API rollout fails
closed. This live check covers visibility changes before callback delivery.
URLs remain short-lived bearer links (Oxy's current limit is 300 seconds), never
stored in posts, public teasers, notifications, search or federation.
Already-issued URLs retain that bounded lifetime; revocation is not retroactive
cancellation of a bearer URL.
