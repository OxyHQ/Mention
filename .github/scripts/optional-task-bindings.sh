#!/usr/bin/env bash

# Adds the OPTIONAL task-definition bindings to the fixed ones the deploy step
# declares, and prints the merged set as one JSON object on stdout:
#
#   {"secrets": {...}, "environment": {...}, "environmentRemovals": [...]}
#
# for the deploy step to hand to deploy-ecs-image.sh as
# TASK_SECRET_OVERRIDES_JSON, TASK_ENV_OVERRIDES_JSON and TASK_ENV_REMOVALS.
#
# There are no optional SECRETS. They existed while a deploy step copied GitHub
# secrets into SSM, and were bound only when that step had written their
# parameter in the same run. With runtime secrets set in SSM by their owner
# (oxy-infra docs/runbooks/46-app-secrets-in-ssm.md) a deploy cannot prove a
# parameter exists, so every secret binding is a fixed one in
# TASK_SECRET_OVERRIDES_JSON, named only after its parameter is written — a task
# definition naming a parameter that does not exist registers fine and then
# cannot start. The secrets object is passed through unchanged.
#
# OPTIONAL ENVIRONMENT (OPTIONAL_TASK_ENV) comes from repository variables, read
# from OPTIONAL_ENV_<NAME>. Set: validated against what the backend's config
# schema accepts and rendered. Unset: REMOVED from the revision, so the code
# default applies and clearing a variable actually withdraws it (the render
# derives from the running revision; not naming a variable removes nothing).
# deploy-ecs-image.sh refuses empty environment values, so "unset" can never be
# rendered as "".
#
# BEHAVIOUR SWITCHES (SWITCH_TASK_ENV) come from repository variables too, read
# from SWITCH_ENV_<NAME>, but are ALWAYS rendered: set, validated and rendered as
# given; unset or empty, rendered as the code default listed in switch_values
# below. Every revision therefore states each switch, so a value left on the live
# revision never outlives the variable that put it there, and rolling a switch
# back is deleting (or resetting) its variable and redeploying the
# configuration. A switch the running image does not read yet is inert.
# packages/backend/src/__tests__/deploySwitchBindings.test.ts holds the defaults
# and accepted values to the backend's config schema.
#
# Secret VALUES never reach this script.

set -euo pipefail

: "${APP:?APP is required}"
: "${AWS_REGION:?AWS_REGION is required}"
: "${AWS_ACCOUNT_ID:?AWS_ACCOUNT_ID is required}"

TASK_SECRET_OVERRIDES_JSON="${TASK_SECRET_OVERRIDES_JSON:-}"
TASK_ENV_OVERRIDES_JSON="${TASK_ENV_OVERRIDES_JSON:-}"
TASK_ENV_REMOVALS="${TASK_ENV_REMOVALS:-}"
OPTIONAL_TASK_ENV="${OPTIONAL_TASK_ENV:-}"
SWITCH_TASK_ENV="${SWITCH_TASK_ENV:-}"

if [[ -n "${OPTIONAL_TASK_SECRETS:-}" || -n "${SYNCED_SECRETS:-}" ]]; then
  echo "::error::OPTIONAL_TASK_SECRETS and SYNCED_SECRETS are retired; bind a secret in TASK_SECRET_OVERRIDES_JSON after writing its SSM parameter." >&2
  exit 1
fi

[[ -n "$TASK_SECRET_OVERRIDES_JSON" ]] || TASK_SECRET_OVERRIDES_JSON='{}'
[[ -n "$TASK_ENV_OVERRIDES_JSON" ]] || TASK_ENV_OVERRIDES_JSON='{}'

if [[ ! "$AWS_ACCOUNT_ID" =~ ^[0-9]{12}$ || ! "$AWS_REGION" =~ ^[a-z0-9-]+$ || ! "$APP" =~ ^[a-z0-9-]+$ ]]; then
  echo "::error::APP, AWS_REGION or AWS_ACCOUNT_ID is malformed." >&2
  exit 1
fi
for json in "$TASK_SECRET_OVERRIDES_JSON" "$TASK_ENV_OVERRIDES_JSON"; do
  if ! jq -e 'type == "object"' <<<"$json" >/dev/null 2>&1; then
    echo "::error::TASK_SECRET_OVERRIDES_JSON and TASK_ENV_OVERRIDES_JSON must be JSON objects." >&2
    exit 1
  fi
done

valid_name() {
  [[ "$1" =~ ^[A-Z][A-Z0-9_]{0,127}$ ]]
}

contains_word() {
  local needle="$1" word
  shift
  for word in $*; do
    [[ "$word" == "$needle" ]] && return 0
  done
  return 1
}

# What the backend's config schema (packages/backend/src/config/index.ts)
# accepts for each optional variable. A value it rejects crash-loops boot and
# the circuit breaker reverts the release; refusing here fails before any
# revision is registered. A name with no rule is refused rather than passed
# through unchecked.
validate_env_value() {
  local name="$1" value="$2"
  case "$name" in
    APPLE_TEAM_ID)
      [[ "$value" =~ ^[A-Z0-9]{10}$ ]]
      ;;
    ANDROID_APP_SIGNING_SHA256)
      [[ "$value" =~ ^([[:xdigit:]]{2}:){31}[[:xdigit:]]{2}(,([[:xdigit:]]{2}:){31}[[:xdigit:]]{2})*$ ]] &&
        [[ "${value^^}" != *'FA:C6:17:45:DC:09:03:78:6F:B9:ED:E6:2A:96:2B:39:9F:73:48:F0:BB:6F:89:9B:83:32:66:75:91:03:3B:9C'* ]]
      ;;
    INSTAGRAM_GRAPH_ENABLED | FEDERATED_MEDIA_DELETE_ENABLED | EDGE_CACHE_PURGE_ENABLED)
      [[ "$value" == "true" || "$value" == "false" ]]
      ;;
    FEED_ENGAGEMENT_RANKS)
      # The readers' switch for post_engagement_ranks (#2119); feedToggle in
      # the config schema. Only on|off here, so the variable reads one way.
      [[ "$value" == "on" || "$value" == "off" ]]
      ;;
    META_GRAPH_API_VERSION)
      [[ "$value" =~ ^v[0-9]{1,3}\.[0-9]{1,3}$ ]]
      ;;
    INSTAGRAM_GRAPH_FOLLOW_BACKFILL_LIMIT)
      [[ "$value" =~ ^[1-9][0-9]{0,2}$ ]] && (( value <= 200 ))
      ;;
    FEDERATION_FOLLOW_SYNC_OVERRIDE)
      # <held cursor ms>-<removals>-<follows>, each count at most 20000: one
      # tick the follow sync's breaker may let through.
      [[ "$value" =~ ^[0-9]{13}-([0-9]{1,5})-([0-9]{1,5})$ ]] &&
        (( 10#${BASH_REMATCH[1]} <= 20000 && 10#${BASH_REMATCH[2]} <= 20000 ))
      ;;
    MENTION_WEB_DOM_ROUTES)
      # The pages served with no React: names of packages/web-dom/pages.json,
      # comma-separated (commaSeparatedDomPages in the config schema).
      [[ "$value" =~ ^[a-z0-9]+(-[a-z0-9]+)*(,[a-z0-9]+(-[a-z0-9]+)*)*$ ]]
      ;;
    *)
      echo "::error::$name has no validation rule in optional-task-bindings.sh; add one before making it optional." >&2
      return 2
      ;;
  esac
}

# Every behaviour switch the deploy may render: the code default FIRST, then the
# other values the backend accepts.
switch_values() {
  case "$1" in
    FEDERATION_DISCOVERY_ADMISSION) echo 'enforce off shadow' ;;
    FEDERATION_FOLLOWED_POLL_BACKOFF | FEDERATION_INBOUND_GATE | FEDERATION_IMPORT_QUALITY | \
      FEDERATION_IMPORT_ADMISSION | FEDERATION_PROFILE_VIEW_POLICY | FEDERATION_UNREQUESTED_MEDIA | \
      FEDERATION_ORIGIN_TOTALS | QUEUE_ADMISSION_MODE)
      echo 'shadow off enforce'
      ;;
    FEDERATION_ORIGIN_TOTALS_DISPLAY) echo 'off on' ;;
    FEDERATION_SIGNATURE_POLICY) echo 'report off enforce' ;;
    FEDERATION_ORIGIN_PEOPLE | FEDERATION_ORIGIN_CHANGES | QUALITY_STORE | \
      QUALITY_SIGNALS | QUALITY_FEEDBACK | FEDERATION_FOLLOW_SYNC) echo 'off shadow enforce' ;;
    QUALITY_ACCOUNT_REVIEW) echo 'true false' ;;
    *) return 1 ;;
  esac
}

secrets="$TASK_SECRET_OVERRIDES_JSON"

environment="$TASK_ENV_OVERRIDES_JSON"
removals="$TASK_ENV_REMOVALS"
for name in $OPTIONAL_TASK_ENV; do
  if ! valid_name "$name"; then
    echo "::error::OPTIONAL_TASK_ENV must be environment variable names; got '$name'." >&2
    exit 1
  fi
  if jq -e --arg name "$name" 'has($name)' <<<"$environment" >/dev/null ||
     contains_word "$name" "$removals"; then
    echo "::error::$name is both a fixed and an optional task environment variable. Remove it from one." >&2
    exit 1
  fi
  value_variable="OPTIONAL_ENV_${name}"
  value="${!value_variable:-}"
  if [[ -z "$value" ]]; then
    removals="${removals:+$removals }$name"
    echo "$name: repository variable unset; removed from the revision so the code default applies." >&2
    continue
  fi
  status=0
  validate_env_value "$name" "$value" || status=$?
  if (( status == 2 )); then
    exit 1
  elif (( status != 0 )); then
    echo "::error::vars.$name='$value' is not a value the backend accepts; refusing before any task definition is registered." >&2
    exit 1
  fi
  environment="$(jq -c --arg name "$name" --arg value "$value" '. + {($name): $value}' <<<"$environment")"
  echo "$name=$value" >&2
done

for name in $SWITCH_TASK_ENV; do
  if ! valid_name "$name"; then
    echo "::error::SWITCH_TASK_ENV must be environment variable names; got '$name'." >&2
    exit 1
  fi
  # Also catches an optional variable of the same name: by now it is in one list
  # or the other.
  if jq -e --arg name "$name" 'has($name)' <<<"$environment" >/dev/null ||
     contains_word "$name" "$removals"; then
    echo "::error::$name is a behaviour switch and also another task environment binding. Remove one." >&2
    exit 1
  fi
  if ! accepted="$(switch_values "$name")"; then
    echo "::error::$name has no entry in switch_values in optional-task-bindings.sh; add its default and accepted values." >&2
    exit 1
  fi
  value_variable="SWITCH_ENV_${name}"
  value="${!value_variable:-}"
  if [[ -z "$value" ]]; then
    value="${accepted%% *}"
    echo "$name=$value (repository variable unset; the code default)" >&2
  else
    # An exact word of the list: `contains_word` would split a value on spaces.
    if [[ ! "$value" =~ ^[a-z]+$ ]] || ! contains_word "$value" "$accepted"; then
      echo "::error::vars.$name='$value' is not one of: $accepted. Refusing before any task definition is registered." >&2
      exit 1
    fi
    echo "$name=$value (repository variable)" >&2
  fi
  environment="$(jq -c --arg name "$name" --arg value "$value" '. + {($name): $value}' <<<"$environment")"
done

jq -cn \
  --argjson secrets "$secrets" \
  --argjson environment "$environment" \
  --arg removals "$removals" \
  '{
    secrets: $secrets,
    environment: $environment,
    environmentRemovals: ($removals | split(" ") | map(select(length > 0)))
  }'
