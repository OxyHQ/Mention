#!/usr/bin/env bash

set -euo pipefail

MCP_ORIGIN="${MCP_ORIGIN:-https://mcp.mention.earth}"
OXY_OAUTH_ORIGIN="${OXY_OAUTH_ORIGIN:-https://api.oxy.so}"
OXY_AUTHORIZATION_ENDPOINT="${OXY_AUTHORIZATION_ENDPOINT:-https://auth.oxy.so/authorize}"

MCP_ORIGIN="${MCP_ORIGIN%/}"
OXY_OAUTH_ORIGIN="${OXY_OAUTH_ORIGIN%/}"
OXY_AUTHORIZATION_ENDPOINT="${OXY_AUTHORIZATION_ENDPOINT%/}"
RESOURCE_METADATA_URL="$MCP_ORIGIN/.well-known/oauth-protected-resource"

# The scopes the deployed resource must advertise. ONE file, read here and by
# test-smoke-mcp.sh, and held equal to the capability catalogue by
# packages/mcp/__tests__/expected-scopes.test.ts. It used to be a list written
# out twice by hand, so a new capability passed CI (the fixture matched its own
# copy) and failed only in production's post-deploy smoke, rolling it back.
EXPECTED_SCOPES_FILE="${EXPECTED_SCOPES_FILE:-$(dirname "${BASH_SOURCE[0]}")/mcp-expected-scopes.json}"

# The central authorization server is outside this deployment's ownership. A
# failure there must page and fail the workflow, but rolling Mention back cannot
# repair it. deploy-ecs-image.sh reserves 75 for exactly that outcome.
readonly EXTERNAL_DEPENDENCY_EXIT=75

smoke_dir="$(mktemp -d)"
temporary_root="$(realpath "${TMPDIR:-/tmp}")"
smoke_dir="$(realpath "$smoke_dir")"

cleanup_smoke_dir() {
  if [[ "$smoke_dir" == "$temporary_root/"* && -d "$smoke_dir" ]]; then
    rm -rf -- "$smoke_dir"
  else
    echo "::warning::Refusing to remove unexpected smoke directory: $smoke_dir"
  fi
}
trap cleanup_smoke_dir EXIT

fetch_json() {
  local output_file="$1"
  local url="$2"
  curl \
    --fail \
    --silent \
    --show-error \
    --max-time 20 \
    --retry 8 \
    --retry-delay 5 \
    --retry-all-errors \
    --output "$output_file" \
    "$url"
}

capture_response() {
  local name="$1"
  shift
  curl \
    --silent \
    --show-error \
    --max-time 20 \
    --retry 8 \
    --retry-delay 5 \
    --retry-all-errors \
    --max-redirs 0 \
    --dump-header "$smoke_dir/$name.headers" \
    --output "$smoke_dir/$name.body" \
    --write-out '%{http_code}' \
    "$@"
}

fetch_json "$smoke_dir/health.json" "$MCP_ORIGIN/health"
if ! jq -e \
  --arg resource "$MCP_ORIGIN" \
  '.status == "ok" and .server == "mention-mcp" and .url == $resource' \
  "$smoke_dir/health.json" >/dev/null; then
  echo "::error::Mention MCP health response does not identify the expected service and resource."
  exit 1
fi

if ! fetch_json \
  "$smoke_dir/authorization-server.json" \
  "$OXY_OAUTH_ORIGIN/.well-known/oauth-authorization-server"; then
  echo "::error::The external Oxy authorization server is unavailable; rolling Mention back cannot repair it."
  exit "$EXTERNAL_DEPENDENCY_EXIT"
fi

if ! jq -e \
  --arg issuer "$OXY_OAUTH_ORIGIN" \
  --arg authorization_endpoint "$OXY_AUTHORIZATION_ENDPOINT" \
  '
    .issuer == $issuer and
    .authorization_endpoint == $authorization_endpoint and
    .token_endpoint == ($issuer + "/auth/mcp/oauth/token") and
    .registration_endpoint == ($issuer + "/auth/mcp/oauth/register") and
    .revocation_endpoint == ($issuer + "/auth/mcp/oauth/revoke") and
    .jwks_uri == ($issuer + "/auth/mcp/oauth/jwks") and
    (.grant_types_supported | index("authorization_code") != null) and
    (.grant_types_supported | index("refresh_token") != null) and
    (.code_challenge_methods_supported == ["S256"]) and
    .resource_parameter_supported == true
  ' "$smoke_dir/authorization-server.json" >/dev/null; then
  echo "::error::The external Oxy authorization-server metadata is invalid; rolling Mention back cannot repair it."
  exit "$EXTERNAL_DEPENDENCY_EXIT"
fi

fetch_json "$smoke_dir/protected-resource.json" "$RESOURCE_METADATA_URL"
if ! jq -e \
  --arg resource "$MCP_ORIGIN" \
  --arg issuer "$OXY_OAUTH_ORIGIN" \
  --slurpfile expected_scopes "$EXPECTED_SCOPES_FILE" \
  '
    .resource == $resource and
    .authorization_servers == [$issuer] and
    .bearer_methods_supported == ["header"] and
    ((.scopes_supported | sort) == ($expected_scopes[0] | sort))
  ' "$smoke_dir/protected-resource.json" >/dev/null; then
  echo "::error::Mention protected-resource metadata does not match its canonical catalog and OAuth authority."
  exit 1
fi

status="$(capture_response auth "$MCP_ORIGIN/mcp")"

if [[ "$status" != "401" ]]; then
  echo "::error::Mention MCP unauthenticated endpoint returned HTTP $status (expected 401)."
  exit 1
fi
if ! tr -d '\r' <"$smoke_dir/auth.headers" \
  | grep -i '^www-authenticate: *Bearer ' \
  | grep -Fqi "resource_metadata=\"$RESOURCE_METADATA_URL\""; then
  echo "::error::Mention MCP 401 is missing its exact protected-resource metadata challenge."
  exit 1
fi

invalid_status="$(capture_response \
  invalid-token \
  --request POST \
  --header 'Authorization: Bearer eyJhbGciOiJFZERTQSJ9.e30.invalid' \
  --header 'Content-Type: application/json' \
  --data '{"jsonrpc":"2.0","id":"smoke","method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"mention-production-smoke","version":"1.0.0"}}}' \
  "$MCP_ORIGIN/mcp")"
if [[ "$invalid_status" != "401" ]]; then
  echo "::error::Mention MCP accepted or mishandled an inactive central token with HTTP $invalid_status (expected 401)."
  exit 1
fi
if ! tr -d '\r' <"$smoke_dir/invalid-token.headers" \
  | grep -i '^www-authenticate: *Bearer ' \
  | grep -Fqi "resource_metadata=\"$RESOURCE_METADATA_URL\""; then
  echo "::error::Mention MCP inactive-token response is missing its exact OAuth discovery challenge."
  exit 1
fi

# Alia's lane. The task registers its catalogue with Oxy at startup and binds
# `/_oxy/mcp` to that registration; until it has, the route answers 503 and
# every Alia call to Mention fails. Bound, an unauthenticated call is a 401 for
# the missing Capability ticket. (curl retries a 503 while the task registers.)
internal_status="$(capture_response \
  internal \
  --request POST \
  --header 'Content-Type: application/json' \
  --data '{"jsonrpc":"2.0","id":"smoke","method":"tools/list"}' \
  "$MCP_ORIGIN/_oxy/mcp")"
if [[ "$internal_status" != "401" ]] || ! jq -e '.error.code == -32001' "$smoke_dir/internal.body" >/dev/null; then
  echo "::error::Mention internal MCP is not bound to its catalogue registration (HTTP $internal_status, expected 401 for a missing Capability ticket)."
  exit 1
fi

# Supply an Oxy-issued access token to also verify the deployed tool schema.
# This probe is read-only and the token is kept out of curl's arguments.
if [[ -n "${MCP_SMOKE_ACCESS_TOKEN:-}" ]]; then
  printf 'Authorization: Bearer %s\n' "$MCP_SMOKE_ACCESS_TOKEN" >"$smoke_dir/tool-auth.header"
  initialize_status="$(capture_response \
    initialize \
    --request POST \
    --header "@$smoke_dir/tool-auth.header" \
    --header 'Accept: application/json, text/event-stream' \
    --header 'Content-Type: application/json' \
    --data '{"jsonrpc":"2.0","id":"smoke-initialize","method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"mention-production-smoke","version":"1.0.0"}}}' \
    "$MCP_ORIGIN/mcp")"
  session_id="$(awk 'tolower($1) == "mcp-session-id:" { sub(/\r$/, "", $2); print $2 }' "$smoke_dir/initialize.headers")"
  if [[ "$initialize_status" != "200" || -z "$session_id" ]]; then
    echo "::error::Mention MCP could not initialize the authenticated smoke session (HTTP $initialize_status)."
    exit 1
  fi
  tools_status="$(capture_response \
    tools \
    --request POST \
    --header "@$smoke_dir/tool-auth.header" \
    --header "Mcp-Session-Id: $session_id" \
    --header 'MCP-Protocol-Version: 2025-06-18' \
    --header 'Accept: application/json, text/event-stream' \
    --header 'Content-Type: application/json' \
    --data '{"jsonrpc":"2.0","id":"smoke-tools","method":"tools/list"}' \
    "$MCP_ORIGIN/mcp")"
  if [[ "$tools_status" != "200" ]] || ! jq -Rse '
    . as $body
    | (try fromjson catch ($body | split("\n") | select(length > 0) | .[]
        | select(startswith("data:")) | .[5:] | fromjson))
    | .result.tools
    | any(.name == "schedule-post" and (.inputSchema |
        ((.required | sort) == ["id", "status"]) and
        (.properties.id.type == "string") and
        ((.properties.status.enum | sort) == ["draft", "scheduled"]) and
        (.properties.scheduledFor.type == "string") and
        (.properties.scheduledFor.format == "date-time")))
  ' "$smoke_dir/tools.body" >/dev/null; then
    echo "::error::Mention MCP scheduling tool schema did not match (HTTP $tools_status)."
    exit 1
  fi
  echo "Mention MCP schedule-post schema smoke check passed."
fi

echo "Mention MCP and central OAuth post-deploy smoke checks passed."
