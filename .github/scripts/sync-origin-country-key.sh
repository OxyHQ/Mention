#!/usr/bin/env bash
# Gives the backend and Mention's Cloudflare zones one key, ORIGIN_COUNTRY_KEY: the proof that a request crossed our
# zones, the only case in which the backend believes `CF-IPCountry` (`middleware/bloomEdgeIdentity.ts`; the film
# catalog's geo-blocking and the Plus checkout's billing country read it).
#
#   .github/scripts/sync-origin-country-key.sh        (AWS credentials; CLOUDFLARE_API_TOKEN)
#
# Why a proof: the origin (oxy-infra's `oxy-edge`) admits only Cloudflare's addresses, but those are every Cloudflare
# customer's, so anyone's Worker can reach it with a country of its choosing. A request-header Transform Rule on each
# zone (phase `http_request_late_transform`, the API host only) SETS `X-Cloudflare-Origin-Key` to the key, which replaces
# whatever a client sent. Its own key, never BLOOM_EDGE_KEY: a value in a zone rule is readable from the dashboard, and
# this one proves nothing but the zone.
#
# Made once, like BLOOM_EDGE_KEY: the deploy role may write SSM but not read it, so the key exists only at the moment
# it is made, and the rules are written then, from the same value. In order:
#   1. the token must read both zones' transform rules (Zone -> Transform Rules: Edit, oxy-infra
#      docs/infra-and-deploys.md). Without it this step changes nothing and warns: a key no rule carries could never be
#      given to the rules later;
#   2. the key goes to SSM without --overwrite: ParameterAlreadyExists means it was made before, with its rules;
#   3. a new key goes into each zone's existing entrypoint ruleset as one rule (POST, or PATCH of our own rule by its
#      `ref`; never a PUT over the ruleset, which would replace the zone's other rules), or into a new entrypoint where
#      the zone has none.
# It writes `bound=true` to $GITHUB_OUTPUT when the parameter exists, so the deploy names it in the task definition (a
# task naming a parameter that does not exist cannot start). It never fails a deploy: the country is unknown until the
# key and the rules agree. A rotation is the parameter's owner deleting it (oxy-infra runbook 46); the next release
# writes a new key and replaces both rules.
#
# The value comes from the runner's CSPRNG (32 bytes, 64 hex characters), is masked, and is never printed or put on a
# command line; neither is the token.
set -euo pipefail

name="${ORIGIN_COUNTRY_KEY_PARAMETER:-/oxy/mention/ORIGIN_COUNTRY_KEY}"
# zone=API host, one per Mention zone.
hosts="${ORIGIN_COUNTRY_HOSTS:-mention.org=api.mention.org mention.earth=api.mention.earth}"
phase='http_request_late_transform'
rule_ref='mention_origin_country_key'
api="${CLOUDFLARE_API_BASE:-https://api.cloudflare.com/client/v4}"

bound() {
  if [[ -n "${GITHUB_OUTPUT:-}" ]]; then echo "bound=$1" >>"$GITHUB_OUTPUT"; fi
}
warn() { echo "::warning::sync-origin-country-key: $*"; }

if [[ -z "${CLOUDFLARE_API_TOKEN:-}" ]]; then
  warn "no CLOUDFLARE_API_TOKEN; nothing changes, and the backend keeps the reader's country unknown."
  bound false
  exit 0
fi

# cf METHOD PATH [JSON body on stdin]: the response goes to $cf_body and its status to $cf_status. The token reaches
# curl from a private file, never its command line, and nothing here prints a request.
cf_dir="$(mktemp -d)"
trap 'rm -rf "$cf_dir"' EXIT
chmod 700 "$cf_dir"
cf_body="$cf_dir/body"
cf_headers="$cf_dir/headers"
printf 'Authorization: Bearer %s\n' "$CLOUDFLARE_API_TOKEN" >"$cf_headers"
cf_status=000
cf() {
  local method="$1" path="$2"
  local args=(-sS -o "$cf_body" -w '%{http_code}' -X "$method" -H "@$cf_headers")
  if [[ "$method" != GET ]]; then args+=(-H 'Content-Type: application/json' --data-binary @-); fi
  cf_status="$(curl "${args[@]}" "$api$path")" || cf_status=000
}
cf_errors() { jq -r '[.errors[]? | "\(.code) \(.message)"] | join("; ")' "$cf_body" 2>/dev/null || true; }

# 1. Both zones, and the right to write their transform rules.
zone_ids=()
zone_hosts=()
zone_rulesets=()
for pair in $hosts; do
  zone="${pair%%=*}"
  host="${pair#*=}"
  cf GET "/zones?name=$zone"
  zone_id="$(jq -r '.result[0].id // empty' "$cf_body" 2>/dev/null || true)"
  if [[ "$cf_status" != 200 || -z "$zone_id" ]]; then
    warn "cannot read the zone $zone (HTTP $cf_status: $(cf_errors)); nothing changes."
    bound false
    exit 0
  fi
  cf GET "/zones/$zone_id/rulesets/phases/$phase/entrypoint"
  case "$cf_status" in
    200) ruleset="$(jq -r '.result.id' "$cf_body")" ;;
    404) ruleset='' ;;
    *)
      warn "the Cloudflare token cannot read $zone's transform rules (HTTP $cf_status: $(cf_errors)). Add Zone -> Transform Rules: Edit to the CI token (oxy-infra docs/infra-and-deploys.md); until then nothing changes and the backend keeps the reader's country unknown."
      bound false
      exit 0
      ;;
  esac
  zone_ids+=("$zone_id")
  zone_hosts+=("$host")
  zone_rulesets+=("$ruleset")
done

# 2. The key, once.
key="$(openssl rand -hex 32)"
if [[ ${#key} -ne 64 ]]; then
  warn "the runner made no key; nothing changes."
  bound false
  exit 0
fi
echo "::add-mask::${key}"

errors="$(mktemp)"
if printf '%s' "$key" | aws ssm put-parameter \
  --name "$name" \
  --type SecureString \
  --description "Mention: the proof Cloudflare's Transform Rules add on the API hosts (X-Cloudflare-Origin-Key), written by CI with the rules" \
  --value file:///dev/stdin >/dev/null 2>"$errors"; then
  rm -f "$errors"
  echo "sync-origin-country-key: wrote a new $name."
elif grep -q 'ParameterAlreadyExists' "$errors"; then
  rm -f "$errors"
  echo "sync-origin-country-key: $name is kept, and so are the zones' rules."
  bound true
  exit 0
else
  cat "$errors" >&2
  rm -f "$errors"
  warn "could not write $name; nothing changes."
  bound false
  exit 0
fi
# From here the parameter exists: the task definition names it whatever the rules do.
bound true

# 3. The rule, on each zone. The value reaches the payload through the environment, never a command line.
export ORIGIN_COUNTRY_KEY_VALUE="$key"
failed=0
for i in "${!zone_ids[@]}"; do
  zone_id="${zone_ids[$i]}"
  host="${zone_hosts[$i]}"
  ruleset="${zone_rulesets[$i]}"
  rule="$(jq -n --arg host "$host" --arg ref "$rule_ref" '{
    ref: $ref,
    description: "Mention: proves to the backend that this request crossed the zone, so it believes CF-IPCountry (Mention .github/scripts/sync-origin-country-key.sh)",
    expression: ("(http.host eq \"" + $host + "\")"),
    action: "rewrite",
    action_parameters: { headers: { "x-cloudflare-origin-key": { operation: "set", value: env.ORIGIN_COUNTRY_KEY_VALUE } } },
    enabled: true
  }')"
  if [[ -z "$ruleset" ]]; then
    # The zone has no entrypoint in this phase yet: a new one holding this rule alone.
    cf POST "/zones/$zone_id/rulesets" <<<"$(jq -n --argjson rule "$rule" --arg phase "$phase" \
      '{name: "default", kind: "zone", phase: $phase, description: "Request header transforms", rules: [$rule]}')"
  else
    cf GET "/zones/$zone_id/rulesets/$ruleset"
    existing="$(jq -r --arg ref "$rule_ref" '[.result.rules[]? | select(.ref == $ref) | .id][0] // empty' "$cf_body" 2>/dev/null || true)"
    if [[ -n "$existing" ]]; then
      cf PATCH "/zones/$zone_id/rulesets/$ruleset/rules/$existing" <<<"$rule"
    else
      cf POST "/zones/$zone_id/rulesets/$ruleset/rules" <<<"$rule"
    fi
  fi
  if [[ "$cf_status" == 200 ]]; then
    echo "sync-origin-country-key: $host carries the key."
  else
    failed=1
    warn "could not write the rule for $host (HTTP $cf_status: $(cf_errors))."
  fi
done
unset ORIGIN_COUNTRY_KEY_VALUE

if [[ "$failed" == 1 ]]; then
  warn "the key in $name and the zones' rules disagree, so the backend keeps the reader's country unknown there. Rotate: the parameter's owner deletes it (oxy-infra runbook 46) and the next release writes both."
fi
