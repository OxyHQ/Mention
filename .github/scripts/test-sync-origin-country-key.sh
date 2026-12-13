#!/usr/bin/env bash

set -euo pipefail

# Drives .github/scripts/sync-origin-country-key.sh against stubbed `curl`, `aws` and `openssl` on PATH, so what it
# promises is testable without Cloudflare or SSM:
#   - a token that cannot read the zones' transform rules changes nothing (no SSM write, `bound=false`) and warns;
#   - a key already in SSM is kept with its rules (`bound=true`, no rule written);
#   - a new key is POSTed into each zone's existing ruleset, or PATCHes our own rule by its ref, or creates the
#     zone's entrypoint where it has none, and nothing is ever PUT over a ruleset;
#   - the key and the token never appear in the output or on curl's command line;
#   - nothing here fails a deploy.

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
script="$repository_root/.github/scripts/sync-origin-country-key.sh"
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT

readonly TOKEN='cf-token-that-must-never-show'
readonly KEY='abababababababababababababababababababababababababababababababab'
readonly ORG_ZONE='zone-org'
readonly EARTH_ZONE='zone-earth'

mkdir -p "$work/bin"

# curl: logs "METHOD PATH" and its argv, stores each body, and answers from $STUB_ROUTES (lines of
# "METHOD PATH STATUS FILE"; the first exact match wins).
cat >"$work/bin/curl" <<'STUB'
#!/usr/bin/env bash
out="" method=GET url="" body=0 prev=""
for arg in "$@"; do
  case "$prev" in
    -o) out="$arg" ;;
    -X) method="$arg" ;;
  esac
  [[ "$arg" == "--data-binary" ]] && body=1
  prev="$arg"
  url="$arg"
done
printf '%s\n' "$*" >>"$STUB_DIR/curl-argv"
path="${url#"$STUB_API"}"
echo "$method $path" >>"$STUB_DIR/calls"
if [[ "$body" == 1 ]]; then
  n=$(wc -l <"$STUB_DIR/calls" | tr -d ' ')
  cat >"$STUB_DIR/body-$n"
fi
while read -r m p status file; do
  if [[ "$m" == "$method" && "$p" == "$path" ]]; then
    cp "$file" "$out"
    printf '%s' "$status"
    exit 0
  fi
done <"$STUB_ROUTES"
echo '{"success":false,"errors":[{"code":7003,"message":"no route"}]}' >"$out"
printf '404'
STUB

# aws: `ssm put-parameter` answers per $STUB_SSM (created | exists).
cat >"$work/bin/aws" <<'STUB'
#!/usr/bin/env bash
cat >"$STUB_DIR/ssm-value"
echo "aws $*" >>"$STUB_DIR/aws-calls"
if [[ "$STUB_SSM" == exists ]]; then
  echo 'An error occurred (ParameterAlreadyExists) when calling the PutParameter operation' >&2
  exit 254
fi
echo '{"Version":1}'
STUB

cat >"$work/bin/openssl" <<STUB
#!/usr/bin/env bash
printf '%s\n' '$KEY'
STUB
chmod +x "$work/bin/"*

json() { printf '%s' "$2" >"$work/$1.json"; }
json zone-org '{"success":true,"result":[{"id":"zone-org"}]}'
json zone-earth '{"success":true,"result":[{"id":"zone-earth"}]}'
json forbidden '{"success":false,"errors":[{"code":10000,"message":"Authentication error"}]}'
json missing '{"success":false,"errors":[{"code":10003,"message":"not found"}]}'
json org-entry '{"success":true,"result":{"id":"rs-org","rules":[]}}'
json org-ruleset-others '{"success":true,"result":{"id":"rs-org","rules":[{"id":"r-bot","ref":"mention_set_verified_bot"},{"id":"r-strip","ref":"mention_strip_verified_bot"}]}}'
json org-ruleset-ours '{"success":true,"result":{"id":"rs-org","rules":[{"id":"r-bot","ref":"mention_set_verified_bot"},{"id":"r-ours","ref":"mention_origin_country_key"}]}}'
json ok '{"success":true,"result":{}}'

failures=0
fail() {
  echo "FAIL [$scenario]: $*" >&2
  failures=$((failures + 1))
}

# run SCENARIO SSM_STATE ROUTE... (route: "METHOD PATH STATUS NAME")
run() {
  scenario="$1"
  local ssm="$2"
  shift 2
  dir="$work/$scenario"
  mkdir -p "$dir"
  : >"$dir/calls"
  : >"$dir/aws-calls"
  : >"$dir/curl-argv"
  : >"$dir/routes"
  local route
  for route in "$@"; do
    read -r m p s n <<<"$route"
    echo "$m $p $s $work/$n.json" >>"$dir/routes"
  done
  : >"$dir/output"
  set +e
  PATH="$work/bin:$PATH" STUB_DIR="$dir" STUB_ROUTES="$dir/routes" STUB_SSM="$ssm" \
    STUB_API='https://cf.test/v4' CLOUDFLARE_API_BASE='https://cf.test/v4' \
    CLOUDFLARE_API_TOKEN="${TOKEN_OVERRIDE-$TOKEN}" GITHUB_OUTPUT="$dir/output" \
    bash "$script" >"$dir/stdout" 2>"$dir/stderr"
  status=$?
  set -e
  [[ "$status" == 0 ]] || fail "exited $status; a deploy must never fail here"
  if grep -q -e "$KEY" -e "$TOKEN" "$dir/stdout" "$dir/stderr"; then
    # The mask line is the one place the key is written, for the runner to hide it.
    if grep -v '^::add-mask::' "$dir/stdout" "$dir/stderr" | grep -q -e "$KEY" -e "$TOKEN"; then
      fail "printed the key or the token"
    fi
  fi
  if grep -q -e "$TOKEN" -e "$KEY" "$dir/curl-argv"; then fail "put the key or the token on curl's command line"; fi
  if grep -q '^PUT ' "$dir/calls"; then fail "PUT over a ruleset"; fi
}
bound_is() { grep -qx "bound=$1" "$dir/output" || fail "expected bound=$1, got: $(cat "$dir/output")"; }
called() { grep -qx "$1" "$dir/calls" || fail "expected the call '$1'"; }
not_called() { if grep -q "$1" "$dir/calls"; then fail "unexpected call matching '$1'"; fi; }
no_ssm_write() { if [[ -s "$dir/aws-calls" ]]; then fail "wrote SSM"; fi; }

zones=('GET /zones?name=mention.org 200 zone-org' 'GET /zones?name=mention.earth 200 zone-earth')

# 1. No token: nothing changes.
TOKEN_OVERRIDE='' run no-token created
bound_is false
no_ssm_write
[[ ! -s "$dir/calls" ]] || fail "called Cloudflare without a token"

# 2. The token lacks Transform Rules: no key is made, so none is ever stranded without its rules.
run no-permission created "${zones[@]}" \
  "GET /zones/$ORG_ZONE/rulesets/phases/http_request_late_transform/entrypoint 403 forbidden"
bound_is false
no_ssm_write
grep -q 'Transform Rules: Edit' "$dir/stdout" || fail "did not say which permission is missing"

# 3. The key exists: kept, with its rules.
run kept exists "${zones[@]}" \
  "GET /zones/$ORG_ZONE/rulesets/phases/http_request_late_transform/entrypoint 200 org-entry" \
  "GET /zones/$EARTH_ZONE/rulesets/phases/http_request_late_transform/entrypoint 404 missing"
bound_is true
not_called '^POST '
not_called '^PATCH '

# 4. A new key: POSTed into mention.org's ruleset beside its other rules; mention.earth gets its entrypoint.
run new-key created "${zones[@]}" \
  "GET /zones/$ORG_ZONE/rulesets/phases/http_request_late_transform/entrypoint 200 org-entry" \
  "GET /zones/$EARTH_ZONE/rulesets/phases/http_request_late_transform/entrypoint 404 missing" \
  "GET /zones/$ORG_ZONE/rulesets/rs-org 200 org-ruleset-others" \
  "POST /zones/$ORG_ZONE/rulesets/rs-org/rules 200 ok" \
  "POST /zones/$EARTH_ZONE/rulesets 200 ok"
bound_is true
called "POST /zones/$ORG_ZONE/rulesets/rs-org/rules"
called "POST /zones/$EARTH_ZONE/rulesets"
[[ "$(cat "$dir/ssm-value")" == "$KEY" ]] || fail "SSM did not get the key"
# The bodies sent: a rule has a `ref`, a new entrypoint a `phase`.
body_with() { for f in "$dir"/body-*; do if jq -e "$1" "$f" >/dev/null 2>&1; then echo "$f"; return 0; fi; done; }
org_body="$(body_with '.ref')"
if [[ -z "$org_body" ]]; then
  fail "no rule body was sent"
else
  jq -e --arg key "$KEY" '.ref == "mention_origin_country_key"
    and .expression == "(http.host eq \"api.mention.org\")"
    and .action == "rewrite"
    and .action_parameters.headers["x-cloudflare-origin-key"] == {operation: "set", value: $key}' "$org_body" >/dev/null ||
    fail "the mention.org rule is not the API host's set of the key: $(jq -c 'del(.action_parameters)' "$org_body")"
fi
earth_body="$(body_with '.phase')"
jq -e '.kind == "zone" and .phase == "http_request_late_transform" and (.rules | length) == 1
  and .rules[0].expression == "(http.host eq \"api.mention.earth\")"' "$earth_body" >/dev/null ||
  fail "mention.earth's new entrypoint is not the API host's rule alone"

# 5. Our rule is already there (a rotation): PATCHed by its id, the zone's other rules untouched.
run rotated created "${zones[@]}" \
  "GET /zones/$ORG_ZONE/rulesets/phases/http_request_late_transform/entrypoint 200 org-entry" \
  "GET /zones/$EARTH_ZONE/rulesets/phases/http_request_late_transform/entrypoint 404 missing" \
  "GET /zones/$ORG_ZONE/rulesets/rs-org 200 org-ruleset-ours" \
  "PATCH /zones/$ORG_ZONE/rulesets/rs-org/rules/r-ours 200 ok" \
  "POST /zones/$EARTH_ZONE/rulesets 200 ok"
bound_is true
called "PATCH /zones/$ORG_ZONE/rulesets/rs-org/rules/r-ours"
not_called "POST /zones/$ORG_ZONE/rulesets/rs-org/rules"
not_called 'r-bot'

# 6. A rule that cannot be written: the deploy goes on, the parameter is bound, and the rotation is named.
run rule-refused created "${zones[@]}" \
  "GET /zones/$ORG_ZONE/rulesets/phases/http_request_late_transform/entrypoint 200 org-entry" \
  "GET /zones/$EARTH_ZONE/rulesets/phases/http_request_late_transform/entrypoint 404 missing" \
  "GET /zones/$ORG_ZONE/rulesets/rs-org 200 org-ruleset-others" \
  "POST /zones/$ORG_ZONE/rulesets/rs-org/rules 403 forbidden" \
  "POST /zones/$EARTH_ZONE/rulesets 200 ok"
bound_is true
grep -q 'Rotate' "$dir/stdout" || fail "did not name the rotation"

if [[ "$failures" -gt 0 ]]; then
  echo "test-sync-origin-country-key: $failures failure(s)" >&2
  exit 1
fi
echo "test-sync-origin-country-key: all scenarios pass"
