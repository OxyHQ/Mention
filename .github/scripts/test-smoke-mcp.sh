#!/usr/bin/env bash

set -euo pipefail

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# Read by the fake curl below (a quoted heredoc, so it must arrive through the
# environment) and by smoke-mcp.sh itself.
export EXPECTED_SCOPES_FILE="$repository_root/.github/scripts/mcp-expected-scopes.json"
test_directory="$(mktemp -d)"
temporary_root="$(realpath "${TMPDIR:-/tmp}")"
test_directory="$(realpath "$test_directory")"

cleanup_test_directory() {
  if [[ "$test_directory" == "$temporary_root/"* && -d "$test_directory" ]]; then
    rm -rf -- "$test_directory"
  else
    echo "Refusing to remove unexpected test directory: $test_directory" >&2
  fi
}
trap cleanup_test_directory EXIT

mkdir -p "$test_directory/bin"

cat >"$test_directory/bin/curl" <<'FAKE_CURL'
#!/usr/bin/env bash
set -euo pipefail

output_file=""
header_file=""
write_out=""
authorization=""
session_id=""
request_body=""
url=""

while (($# > 0)); do
  case "$1" in
    --output | --dump-header | --write-out | --header | --request | --data | --max-time | --retry | --retry-delay)
      option="$1"
      value="$2"
      shift 2
      case "$option" in
        --output) output_file="$value" ;;
        --dump-header) header_file="$value" ;;
        --write-out) write_out="$value" ;;
        --data) request_body="$value" ;;
        --header)
          if [[ "$value" == Authorization:* ]]; then
            authorization="$value"
          elif [[ "$value" == @* ]]; then
            authorization="$(cat "${value#@}")"
          elif [[ "$value" == 'Mcp-Session-Id: '* ]]; then
            session_id="${value#Mcp-Session-Id: }"
          fi
          ;;
      esac
      ;;
    --fail | --silent | --show-error | --retry-all-errors)
      shift
      ;;
    --max-redirs)
      shift 2
      ;;
    http://* | https://*)
      url="$1"
      shift
      ;;
    *)
      echo "Unexpected fake curl argument: $1" >&2
      exit 2
      ;;
  esac
done

status=200
headers='Content-Type: application/json'
body='{}'

case "$url" in
  https://mcp.mention.test/health)
    body='{"status":"ok","server":"mention-mcp","url":"https://mcp.mention.test","transport":["streamable-http"]}'
    if [[ "${BROKEN_CASE:-}" == "wrong-health-resource" ]]; then
      body='{"status":"ok","server":"mention-mcp","url":"https://mcp.other.test"}'
    fi
    ;;
  https://api.oxy.test/.well-known/oauth-authorization-server)
    if [[ "${BROKEN_CASE:-}" == "external-as-unavailable" ]]; then
      exit 22
    fi
    methods='["S256"]'
    if [[ "${BROKEN_CASE:-}" == "missing-s256" ]]; then
      methods='[]'
    fi
    body="{\"issuer\":\"https://api.oxy.test\",\"authorization_endpoint\":\"https://auth.oxy.test/authorize\",\"token_endpoint\":\"https://api.oxy.test/auth/mcp/oauth/token\",\"registration_endpoint\":\"https://api.oxy.test/auth/mcp/oauth/register\",\"revocation_endpoint\":\"https://api.oxy.test/auth/mcp/oauth/revoke\",\"jwks_uri\":\"https://api.oxy.test/auth/mcp/oauth/jwks\",\"grant_types_supported\":[\"authorization_code\",\"refresh_token\"],\"code_challenge_methods_supported\":$methods,\"resource_parameter_supported\":true}"
    ;;
  https://mcp.mention.test/.well-known/oauth-protected-resource)
    resource='https://mcp.mention.test'
    if [[ "${BROKEN_CASE:-}" == "wrong-resource" ]]; then
      resource='https://mcp.other.test'
    fi
    scopes="$(jq -c . "$EXPECTED_SCOPES_FILE")"
    if [[ "${BROKEN_CASE:-}" == "wrong-scopes" ]]; then
      scopes='["social.read"]'
    fi
    body="{\"resource\":\"$resource\",\"authorization_servers\":[\"https://api.oxy.test\"],\"bearer_methods_supported\":[\"header\"],\"scopes_supported\":$scopes}"
    ;;
  https://mcp.mention.test/mcp)
    status=401
    headers='WWW-Authenticate: Bearer realm="mention-mcp", resource_metadata="https://mcp.mention.test/.well-known/oauth-protected-resource"'
    if [[ -z "$authorization" && "${BROKEN_CASE:-}" == "missing-challenge" ]]; then
      headers='Content-Type: application/json'
    elif [[ -n "$authorization" && "${BROKEN_CASE:-}" == "inactive-token-accepted" ]]; then
      status=200
    fi
    if [[ "$authorization" == 'Authorization: Bearer test-access-token' && "$request_body" == *'"method":"initialize"'* ]]; then
      status=200
      headers='Mcp-Session-Id: smoke-session'
    elif [[ "$authorization" == 'Authorization: Bearer test-access-token' && "$session_id" == 'smoke-session' && "$request_body" == *'"method":"tools/list"'* ]]; then
      status=200
      headers='Content-Type: text/event-stream'
      body='data: {"result":{"tools":[{"name":"schedule-post","inputSchema":{"required":["id","status"],"properties":{"id":{"type":"string"},"status":{"enum":["scheduled","draft"]},"scheduledFor":{"type":"string","format":"date-time"}}}}]}}'
      if [[ "${BROKEN_CASE:-}" == "missing-schedule-tool" ]]; then
        body='data: {"result":{"tools":[]}}'
      fi
    fi
    ;;
  https://mcp.mention.test/_oxy/mcp)
    status=401
    body='{"jsonrpc":"2.0","error":{"code":-32001,"message":"Capability authentication required."},"id":null}'
    if [[ "${BROKEN_CASE:-}" == "internal-unregistered" ]]; then
      status=503
      body='{"jsonrpc":"2.0","error":{"code":-32000,"message":"Internal MCP catalogue is not registered with Oxy."},"id":null}'
    fi
    ;;
  *)
    echo "Unexpected fake curl URL: $url" >&2
    exit 2
    ;;
esac

if [[ -n "$header_file" ]]; then
  printf 'HTTP/2 %s\r\n%s\r\n\r\n' "$status" "$headers" >"$header_file"
fi
if [[ -n "$output_file" ]]; then
  printf '%s' "$body" >"$output_file"
else
  printf '%s' "$body"
fi
if [[ -n "$write_out" ]]; then
  printf '%s' "$status"
fi
FAKE_CURL
chmod +x "$test_directory/bin/curl"

run_smoke() {
  env \
    PATH="$test_directory/bin:$PATH" \
    MCP_ORIGIN=https://mcp.mention.test \
    OXY_OAUTH_ORIGIN=https://api.oxy.test \
    OXY_AUTHORIZATION_ENDPOINT=https://auth.oxy.test/authorize \
    MCP_SMOKE_ACCESS_TOKEN=test-access-token \
    BROKEN_CASE="${1:-}" \
    bash "$repository_root/.github/scripts/smoke-mcp.sh"
}

run_smoke >"$test_directory/success.log"
grep -F 'Mention MCP and central OAuth post-deploy smoke checks passed.' \
  "$test_directory/success.log" >/dev/null
grep -F 'Mention MCP schedule-post schema smoke check passed.' \
  "$test_directory/success.log" >/dev/null

for broken_case in \
  wrong-health-resource \
  missing-s256 \
  wrong-resource \
  wrong-scopes \
  missing-challenge \
  inactive-token-accepted \
  missing-schedule-tool \
  internal-unregistered; do
  if run_smoke "$broken_case" >"$test_directory/$broken_case.log" 2>&1; then
    echo "Smoke gate accepted broken fixture: $broken_case" >&2
    exit 1
  fi
done

set +e
run_smoke external-as-unavailable \
  >"$test_directory/external-as-unavailable.log" 2>&1
external_status=$?
set -e
if [[ "$external_status" != "75" ]]; then
  echo "External authorization-server failure returned $external_status instead of 75." >&2
  exit 1
fi

echo "Mention MCP smoke gate fixture tests passed."
