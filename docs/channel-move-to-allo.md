# Moving the channel to Allo

Runbook for the one-time move of the owner's Mention channel to an Allo standard channel
(Allo's ADR 0004 §8). The owner chose **move**, not copy: each post becomes a message of the
Allo channel and is then deleted here. There is no redirect (the owner's clean cut): a moved
post's old `/p/<id>` answers 404, Mention's normal answer for a deleted post. Background on what a channel is here: [channels-and-lanes](./channels-and-lanes.md).

**Status (2026-12-14):** Allo's channels are live in production and the owner said go for the
**apply** pass. The **delete** pass needs his separate go, after he has reviewed the Allo channel.
The channel account (`@notasdenate`) stays in Mention as an ordinary profile laid out as a
Publication, without the moved posts; its ActivityPub actor is not deleted.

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

Plan and apply run from GitHub, never from a laptop: **Move the channel to Allo**
(`.github/workflows/run-channel-move.yml`), dispatched from `main` by a login in its
`OPERATORS`, runs the script as an ECS one-shot of the live task definition and leaves the counts
(and, for a plan, one line per post: place, date, type, status, why it is skipped or what it
becomes; never its text) in the step summary and the `channel-move-<mode>` artifact.

Mention calls Allo as itself (Oxy ADR 0066): its service client acts for the channel account with
the person who operates it as the requester (`--operator-oxy-user-id`). Mention declares Allo
(write) in Oxy's first-party registry; Oxy checks live that the person holds `account:act_as`
over the channel and records the use in their account's activity; Allo admits such a caller only
on `GET /v1/channels/:id`, `POST /v1/channels` and `POST /v1/channels/:id/posts`. No session,
token or secret of the person's is used.

```bash
# 1. Plan: reads only. Check every post, what it becomes, what is skipped and why.
gh workflow run run-channel-move.yml --ref main -f mode=plan \
  -f channel_oxy_user_id=<channel account id> -f channel_username=<channel username>

# 2. Apply (the owner's go): creates or finds the Allo channel and publishes; idempotent, so a
#    failed run (exit 75) is simply run again until nothing fails.
gh workflow run run-channel-move.yml --ref main -f mode=apply \
  -f channel_oxy_user_id=<channel account id> -f channel_username=<channel username> \
  -f operator_oxy_user_id=<the operator's Oxy account id> -f confirm='MOVE THE CHANNEL TO ALLO'
```

Then the channel's followers (the owner's decision, 2026-12-14): `moveChannelFollowersToAllo`
follows the Allo channel for each local person who followed the channel on Mention (Oxy's follow
graph). Federated followers, accounts that are not a person's and the channel account itself are
skipped and reported. Mention acts for each follower themselves (`actingFor` with no requester):
Oxy checks live that it is an active personal account and records the use in that person's
activity, and Allo takes such a caller on `POST /v1/channels/:id/follow` only for the person
themselves. A follower who already follows is not followed again.

```bash
# 3. Followers plan: reads only. Who would follow, who is skipped and why (by place, never by id).
gh workflow run run-channel-move.yml --ref main -f mode=followers-plan \
  -f channel_oxy_user_id=<channel account id> -f channel_username=<channel username>

# 4. Followers apply: follows for each of them; idempotent, run again after an exit 75.
gh workflow run run-channel-move.yml --ref main -f mode=followers-apply \
  -f channel_oxy_user_id=<channel account id> -f channel_username=<channel username> \
  -f confirm='FOLLOW THE CHANNEL ON ALLO FOR ITS FOLLOWERS'
```

The delete pass (`--mode=delete --confirm=moveChannelToAllo`, only posts with a `channel_moves`
row, through Mention's own deletion path) is not in the workflow: it is added with the owner's
second go, by its own reviewed change.

The Allo handle defaults to the channel's username, lowercased, with anything outside
`[a-z0-9_]` turned into `_`. Keep the reports with the owner's records.

## Rollback

- **Followers**: each person can unfollow the Allo channel; nothing in Mention changes.

- **Before the delete pass**, nothing is lost: delete the Allo messages (each carries
  `sourceRef = mention:<postId>`, or delete the whole Allo channel) and
  `DELETE FROM channel_moves WHERE allo_channel_handle = '<handle>'`.
- **After the delete pass**, the posts can be published again from the Allo copies and the
  apply report (text, media URLs, original dates), but their likes, replies, reposts and
  federation history are gone. That is why the delete waits for its own go.
