#!/usr/bin/env bash

# Offline cases for optional-task-bindings.sh. Secret bindings pass through
# untouched: there are no optional secrets since runtime secrets moved to SSM
# only, and the retired inputs that used to drive them are refused.

set -euo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/optional-task-bindings.sh"
failures=0

run() {
  env -i PATH="$PATH" \
    APP=mention AWS_REGION=us-west-2 AWS_ACCOUNT_ID=237343248947 \
    TASK_SECRET_OVERRIDES_JSON='{"DATABASE_URL":"arn:aws:ssm:us-west-2:237343248947:parameter/oxy/mention/DATABASE_URL"}' \
    TASK_ENV_OVERRIDES_JSON='{"WEB_SHELL_ORIGIN":"https://shell.mention.earth"}' \
    TASK_ENV_REMOVALS='ATPROTO_ENABLED' \
    OPTIONAL_TASK_ENV='INSTAGRAM_GRAPH_ENABLED META_GRAPH_API_VERSION INSTAGRAM_GRAPH_FOLLOW_BACKFILL_LIMIT FEDERATED_MEDIA_DELETE_ENABLED' \
    "$@" bash "$script" 2>/dev/null
}

expect() {
  local case_name="$1" filter="$2"
  shift 2
  local output
  if ! output="$(run "$@")"; then
    echo "FAIL $case_name: script exited non-zero" >&2
    failures=$((failures + 1))
    return
  fi
  if ! jq -e "$filter" <<<"$output" >/dev/null; then
    echo "FAIL $case_name: $output" >&2
    failures=$((failures + 1))
  fi
}

expect_refusal() {
  local case_name="$1"
  shift
  if run "$@" >/dev/null; then
    echo "FAIL $case_name: expected a refusal" >&2
    failures=$((failures + 1))
  fi
}

# Nothing set: fixed bindings pass through untouched, and every optional
# variable is removed so the code default applies.
expect 'nothing-set' '
  .secrets == {"DATABASE_URL":"arn:aws:ssm:us-west-2:237343248947:parameter/oxy/mention/DATABASE_URL"}
  and .environment == {"WEB_SHELL_ORIGIN":"https://shell.mention.earth"}
  and .environmentRemovals == ["ATPROTO_ENABLED","INSTAGRAM_GRAPH_ENABLED","META_GRAPH_API_VERSION","INSTAGRAM_GRAPH_FOLLOW_BACKFILL_LIMIT","FEDERATED_MEDIA_DELETE_ENABLED"]'

# The optional-secret inputs belonged to the retired GitHub-to-SSM sync. A
# workflow still passing them is refused rather than silently binding nothing.
expect_refusal 'retired-optional-secrets' OPTIONAL_TASK_SECRETS='META_GRAPH_ACCESS_TOKEN'
expect_refusal 'retired-synced-secrets' SYNCED_SECRETS='META_GRAPH_ACCESS_TOKEN'

# Set variables render; unset ones are removed.
expect 'flags-set' '
  .environment.INSTAGRAM_GRAPH_ENABLED == "true"
  and .environment.META_GRAPH_API_VERSION == "v23.0"
  and .environment.INSTAGRAM_GRAPH_FOLLOW_BACKFILL_LIMIT == "200"
  and .environment.FEDERATED_MEDIA_DELETE_ENABLED == "false"
  and .environmentRemovals == ["ATPROTO_ENABLED"]' \
  OPTIONAL_ENV_INSTAGRAM_GRAPH_ENABLED=true \
  OPTIONAL_ENV_META_GRAPH_API_VERSION=v23.0 \
  OPTIONAL_ENV_INSTAGRAM_GRAPH_FOLLOW_BACKFILL_LIMIT=200 \
  OPTIONAL_ENV_FEDERATED_MEDIA_DELETE_ENABLED=false

# Values the backend's config schema would reject at boot are refused here.
expect_refusal 'bad-boolean' OPTIONAL_ENV_INSTAGRAM_GRAPH_ENABLED=TRUE
expect_refusal 'bad-boolean-yes' OPTIONAL_ENV_FEDERATED_MEDIA_DELETE_ENABLED=yes
expect_refusal 'bad-version' OPTIONAL_ENV_META_GRAPH_API_VERSION=23.0
expect_refusal 'limit-zero' OPTIONAL_ENV_INSTAGRAM_GRAPH_FOLLOW_BACKFILL_LIMIT=0
expect_refusal 'limit-too-high' OPTIONAL_ENV_INSTAGRAM_GRAPH_FOLLOW_BACKFILL_LIMIT=201
expect_refusal 'limit-not-integer' OPTIONAL_ENV_INSTAGRAM_GRAPH_FOLLOW_BACKFILL_LIMIT=5.5

# The edge purge's off switch takes the backend's boolean, and nothing else.
expect 'edge-purge-off' '.environment.EDGE_CACHE_PURGE_ENABLED == "false"' \
  OPTIONAL_TASK_ENV=EDGE_CACHE_PURGE_ENABLED OPTIONAL_ENV_EDGE_CACHE_PURGE_ENABLED=false
expect 'edge-purge-unset' '.environmentRemovals == ["ATPROTO_ENABLED","EDGE_CACHE_PURGE_ENABLED"]' \
  OPTIONAL_TASK_ENV=EDGE_CACHE_PURGE_ENABLED
expect_refusal 'edge-purge-not-boolean' OPTIONAL_TASK_ENV=EDGE_CACHE_PURGE_ENABLED OPTIONAL_ENV_EDGE_CACHE_PURGE_ENABLED=off

# The popular-feed readers' switch (#2119) takes on|off only; unset withdraws
# it, so the code default (off) applies.
expect 'engagement-ranks-on' '.environment.FEED_ENGAGEMENT_RANKS == "on"' \
  OPTIONAL_TASK_ENV=FEED_ENGAGEMENT_RANKS OPTIONAL_ENV_FEED_ENGAGEMENT_RANKS=on
expect 'engagement-ranks-off' '.environment.FEED_ENGAGEMENT_RANKS == "off"' \
  OPTIONAL_TASK_ENV=FEED_ENGAGEMENT_RANKS OPTIONAL_ENV_FEED_ENGAGEMENT_RANKS=off
expect 'engagement-ranks-unset' '.environmentRemovals == ["ATPROTO_ENABLED","FEED_ENGAGEMENT_RANKS"]' \
  OPTIONAL_TASK_ENV=FEED_ENGAGEMENT_RANKS
expect_refusal 'engagement-ranks-boolean' OPTIONAL_TASK_ENV=FEED_ENGAGEMENT_RANKS OPTIONAL_ENV_FEED_ENGAGEMENT_RANKS=true
expect_refusal 'engagement-ranks-case' OPTIONAL_TASK_ENV=FEED_ENGAGEMENT_RANKS OPTIONAL_ENV_FEED_ENGAGEMENT_RANKS=ON
expect 'dom-routes-one' '.environment.MENTION_WEB_DOM_ROUTES == "transparency"' \
  OPTIONAL_TASK_ENV=MENTION_WEB_DOM_ROUTES OPTIONAL_ENV_MENTION_WEB_DOM_ROUTES=transparency
expect 'dom-routes-two' '.environment.MENTION_WEB_DOM_ROUTES == "transparency,about-page"' \
  OPTIONAL_TASK_ENV=MENTION_WEB_DOM_ROUTES OPTIONAL_ENV_MENTION_WEB_DOM_ROUTES=transparency,about-page
expect 'dom-routes-unset' '.environmentRemovals == ["ATPROTO_ENABLED","MENTION_WEB_DOM_ROUTES"]' \
  OPTIONAL_TASK_ENV=MENTION_WEB_DOM_ROUTES
expect_refusal 'dom-routes-case' OPTIONAL_TASK_ENV=MENTION_WEB_DOM_ROUTES OPTIONAL_ENV_MENTION_WEB_DOM_ROUTES=Transparency
expect_refusal 'dom-routes-space' OPTIONAL_TASK_ENV=MENTION_WEB_DOM_ROUTES 'OPTIONAL_ENV_MENTION_WEB_DOM_ROUTES=a, b'
expect_refusal 'dom-routes-trailing-comma' OPTIONAL_TASK_ENV=MENTION_WEB_DOM_ROUTES OPTIONAL_ENV_MENTION_WEB_DOM_ROUTES=a,

# App link identities reach the running task through the same optional path.
fingerprint='AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB:AB'
expect 'app-identities-set' '.environment.APPLE_TEAM_ID == "ABCDE12345" and (.environment.ANDROID_APP_SIGNING_SHA256 | contains(","))' \
  OPTIONAL_TASK_ENV='APPLE_TEAM_ID ANDROID_APP_SIGNING_SHA256' \
  OPTIONAL_ENV_APPLE_TEAM_ID=ABCDE12345 \
  OPTIONAL_ENV_ANDROID_APP_SIGNING_SHA256="$fingerprint,$fingerprint"
expect 'app-identities-unset' '.environmentRemovals == ["ATPROTO_ENABLED","APPLE_TEAM_ID","ANDROID_APP_SIGNING_SHA256"]' \
  OPTIONAL_TASK_ENV='APPLE_TEAM_ID ANDROID_APP_SIGNING_SHA256'
expect_refusal 'invalid-apple-team' OPTIONAL_TASK_ENV=APPLE_TEAM_ID OPTIONAL_ENV_APPLE_TEAM_ID=invalid.team
expect_refusal 'invalid-fingerprint' OPTIONAL_TASK_ENV=ANDROID_APP_SIGNING_SHA256 OPTIONAL_ENV_ANDROID_APP_SIGNING_SHA256=AA:BB
expect_refusal 'trailing-fingerprint-comma' OPTIONAL_TASK_ENV=ANDROID_APP_SIGNING_SHA256 OPTIONAL_ENV_ANDROID_APP_SIGNING_SHA256="$fingerprint,"
expect_refusal 'public-debug-cert' OPTIONAL_TASK_ENV=ANDROID_APP_SIGNING_SHA256 OPTIONAL_ENV_ANDROID_APP_SIGNING_SHA256='FA:C6:17:45:DC:09:03:78:6F:B9:ED:E6:2A:96:2B:39:9F:73:48:F0:BB:6F:89:9B:83:32:66:75:91:03:3B:9C'

# The follow sync's breaker override: a held cursor and two bounded counts.
override='FEDERATION_FOLLOW_SYNC_OVERRIDE'
expect 'follow-override-set' '.environment.FEDERATION_FOLLOW_SYNC_OVERRIDE == "1764500000000-20000-00500"' \
  OPTIONAL_TASK_ENV="$override" OPTIONAL_ENV_FEDERATION_FOLLOW_SYNC_OVERRIDE=1764500000000-20000-00500
expect 'follow-override-unset' '.environmentRemovals == ["ATPROTO_ENABLED","FEDERATION_FOLLOW_SYNC_OVERRIDE"]' \
  OPTIONAL_TASK_ENV="$override"
for refused in on 1764500000000 1764500000000-2000 1764500000000-20001-0 1764500000000-0-99999 \
  176450000000-1-1 1764500000000-1-1-1 '1764500000000-1-1 '; do
  expect_refusal "follow-override-$refused" OPTIONAL_TASK_ENV="$override" \
    "OPTIONAL_ENV_FEDERATION_FOLLOW_SYNC_OVERRIDE=$refused"
done

# An optional name with no validation rule is refused, not passed through.
expect_refusal 'unknown-optional-env' OPTIONAL_TASK_ENV='SOMETHING_NEW' OPTIONAL_ENV_SOMETHING_NEW=x

# A variable that is both fixed and optional is ambiguous; refuse rather than pick.
expect_refusal 'env-both-fixed-and-optional' OPTIONAL_TASK_ENV='WEB_SHELL_ORIGIN'
expect_refusal 'env-both-removed-and-optional' OPTIONAL_TASK_ENV='ATPROTO_ENABLED'

# Behaviour switches are rendered on every revision: the code default when the
# repository variable is unset or empty, never removed, never left to the live
# revision.
switches='FEDERATION_DISCOVERY_ADMISSION FEDERATION_FOLLOWED_POLL_BACKOFF FEDERATION_ORIGIN_TOTALS_DISPLAY FEDERATION_SIGNATURE_POLICY FEDERATION_FOLLOW_SYNC QUALITY_STORE QUALITY_ACCOUNT_REVIEW QUEUE_ADMISSION_MODE'
expect 'switch-defaults' '
  .environment == {
    "WEB_SHELL_ORIGIN": "https://shell.mention.earth",
    "FEDERATION_DISCOVERY_ADMISSION": "enforce",
    "FEDERATION_FOLLOWED_POLL_BACKOFF": "shadow",
    "FEDERATION_ORIGIN_TOTALS_DISPLAY": "off",
    "FEDERATION_SIGNATURE_POLICY": "report",
    "FEDERATION_FOLLOW_SYNC": "off",
    "QUALITY_STORE": "off",
    "QUALITY_ACCOUNT_REVIEW": "true",
    "QUEUE_ADMISSION_MODE": "shadow"
  }
  and .environmentRemovals == ["ATPROTO_ENABLED"]' \
  OPTIONAL_TASK_ENV= SWITCH_TASK_ENV="$switches" SWITCH_ENV_FEDERATION_FOLLOWED_POLL_BACKOFF=
expect 'switches-set' '
  .environment.FEDERATION_FOLLOWED_POLL_BACKOFF == "enforce"
  and .environment.FEDERATION_ORIGIN_TOTALS_DISPLAY == "on"
  and .environment.FEDERATION_SIGNATURE_POLICY == "off"
  and .environment.FEDERATION_FOLLOW_SYNC == "shadow"
  and .environment.QUALITY_ACCOUNT_REVIEW == "false"
  and .environment.QUEUE_ADMISSION_MODE == "shadow"
  and .environmentRemovals == ["ATPROTO_ENABLED"]' \
  OPTIONAL_TASK_ENV= SWITCH_TASK_ENV="$switches" \
  SWITCH_ENV_FEDERATION_FOLLOWED_POLL_BACKOFF=enforce \
  SWITCH_ENV_FEDERATION_ORIGIN_TOTALS_DISPLAY=on \
  SWITCH_ENV_FEDERATION_SIGNATURE_POLICY=off \
  SWITCH_ENV_FEDERATION_FOLLOW_SYNC=shadow \
  SWITCH_ENV_QUALITY_ACCOUNT_REVIEW=false

refuse_switch() {
  local case_name="$1" name="$2" value="$3"
  expect_refusal "$case_name" OPTIONAL_TASK_ENV= SWITCH_TASK_ENV="$name" "SWITCH_ENV_${name}=${value}"
}
refuse_switch 'switch-unknown-value' FEDERATION_INBOUND_GATE enforced
refuse_switch 'switch-wrong-case' FEDERATION_INBOUND_GATE Enforce
refuse_switch 'switch-blank' FEDERATION_INBOUND_GATE ' '
refuse_switch 'switch-padded' FEDERATION_INBOUND_GATE 'enforce '
refuse_switch 'switch-two-words' FEDERATION_INBOUND_GATE 'off enforce'
refuse_switch 'switch-newline' FEDERATION_INBOUND_GATE $'shadow\nenforce'
refuse_switch 'switch-other-vocabulary' FEDERATION_SIGNATURE_POLICY shadow
refuse_switch 'switch-display-enforce' FEDERATION_ORIGIN_TOTALS_DISPLAY enforce
refuse_switch 'switch-boolean-yes' QUALITY_ACCOUNT_REVIEW yes
refuse_switch 'switch-follow-sync-on' FEDERATION_FOLLOW_SYNC on
expect_refusal 'switch-without-rule' OPTIONAL_TASK_ENV= SWITCH_TASK_ENV=SOMETHING_NEW SWITCH_ENV_SOMETHING_NEW=off
expect_refusal 'switch-also-fixed' OPTIONAL_TASK_ENV= SWITCH_TASK_ENV=QUALITY_STORE \
  TASK_ENV_OVERRIDES_JSON='{"QUALITY_STORE":"off"}'
expect_refusal 'switch-also-removed' OPTIONAL_TASK_ENV= SWITCH_TASK_ENV=QUALITY_STORE \
  TASK_ENV_REMOVALS=QUALITY_STORE
expect_refusal 'switch-also-optional' OPTIONAL_TASK_ENV=EDGE_CACHE_PURGE_ENABLED \
  SWITCH_TASK_ENV=EDGE_CACHE_PURGE_ENABLED

if (( failures > 0 )); then
  echo "$failures optional-task-bindings case(s) failed." >&2
  exit 1
fi
echo "optional-task-bindings: all cases passed."
