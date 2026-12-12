# Moving the channel to Allo

Runbook for the one-time move of the owner's Mention channel to an Allo standard channel
(Allo's ADR 0004 §8). The owner chose **move**, not copy: each post becomes a message of the
Allo channel and is then deleted here. There is no redirect (the owner's clean cut): a moved
post's old `/p/<id>` answers 404, Mention's normal answer for a deleted post. Background on what a channel is here: [channels-and-lanes](./channels-and-lanes.md).

**Nothing here runs until Allo's channels are live in production and the owner says go.** The
delete pass needs a second, separate go.

## Pieces

| Piece                     | Where                                                                                              |
| ------------------------- | -------------------------------------------------------------------------------------------------- |
| The script (three passes) | `packages/backend/src/scripts/moveChannelToAllo.ts`                                                |
| The move's record         | `channel_moves` (`packages/backend/src/db/schema/channelMoves.ts`, migration `0198_channel_moves`) |

`channel_moves` holds where each post went (Mention post id → Allo handle and message id). Only
the script reads it: the apply pass skips what is already there (with Allo's `sourceRef`, a
rerun never duplicates), the delete pass deletes only posts it lists, and it is the map the
reports and a rollback read. No page or route reads it.

What moves: the channel account's own published posts (text, image, video, and quotes, whose
quoted post becomes a link), oldest first, each with its original date. Replies, boosts,
reposts, polls and unpublished posts stay. Links stay in the text; a link card's URL is added
to the text when the text does not already carry it. Media that is a Mention (Oxy) file moves
by its Oxy Cloud URL; anything else (federated copies) is copied into the channel's Oxy files
first. Withheld media is not moved, and neither is an attached place (Allo has none; the plan
says so per post). Nothing is cut: a post Allo cannot hold whole is skipped and reported: over
Allo's limits (4,096 characters, 10 media), not public (an Allo standard channel is), marked
sensitive (an Allo post has no content warning), or carrying a poll, an article, an event, a
room, a podcast or a case. A quote of a post that is moved and deleted too keeps a `/p/<id>`
link that answers 404 after the delete pass.

After the delete pass, a moved post is gone from Mention like any deleted post: its page and
sub-pages answer 404, ActivityPub fetches too, and the federated Delete has gone out.

## Running it

The plan runs from GitHub, never from a laptop: **Plan the channel move to Allo**
(`.github/workflows/run-channel-move-plan.yml`), dispatched from `main` by a login in its
`OPERATORS`, runs `--mode=plan` (and nothing else) as an ECS one-shot of the live task
definition, and leaves the counts and one line per post (place, date, type, status, why it
is skipped or what it becomes; never its text) in the step summary and the
`channel-move-plan` artifact:

```bash
gh workflow run run-channel-move-plan.yml --ref main \
  -f channel_oxy_user_id=<channel account id> -f channel_username=<channel username>
```

Apply and delete are an ECS one-shot on the live backend image (`bun`), like the Telegram import
([import](./import.mdx)). Every option is an argument; the operator's Oxy session bearer is
`ALLO_OPERATOR_TOKEN`, given only to the apply run as a one-time container override (never on
the task definition, never an argument, never printed). Sign that session out after the run.

```bash
# 1. Plan: reads only. Check the report: every post, what it becomes, what is skipped and why.
bun src/scripts/moveChannelToAllo.ts --mode=plan \
  --channel-oxy-user-id=<channel account id> --channel-username=<channel username> \
  [--allo-handle=<handle>] --report=/tmp/plan.json

# 2. Apply (go 1): creates or finds the Allo channel and publishes; idempotent, rerun until 0 failed.
ALLO_OPERATOR_TOKEN=… bun src/scripts/moveChannelToAllo.ts --mode=apply --confirm=moveChannelToAllo \
  --channel-oxy-user-id=… --channel-username=… --allo-api-url=https://api.allo.you \
  --operator-oxy-user-id=<the operator's account id> --report=/tmp/apply.json

# 3. Delete (go 2, after the owner checked the Allo channel): only posts with a mapping row.
bun src/scripts/moveChannelToAllo.ts --mode=delete --confirm=moveChannelToAllo \
  --channel-oxy-user-id=… --channel-username=… --report=/tmp/delete.json
```

The Allo handle defaults to the channel's username, lowercased, with anything outside
`[a-z0-9_]` turned into `_`. Exit code 75 means some posts failed: run the same pass again.
Keep the three reports with the owner's records.

## Rollback

- **Before the delete pass**, nothing is lost: delete the Allo messages (each carries
  `sourceRef = mention:<postId>`, or delete the whole Allo channel) and
  `DELETE FROM channel_moves WHERE allo_channel_handle = '<handle>'`.
- **After the delete pass**, the posts can be published again from the Allo copies and the
  apply report (text, media URLs, original dates), but their likes, replies, reposts and
  federation history are gone. That is why the delete waits for its own go.
