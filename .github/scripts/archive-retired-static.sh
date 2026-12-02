#!/usr/bin/env bash
# Keep the files a release retires fetchable for 7 days, in R2.
#
# The carry (carry-previous-static.sh) ships release N-1's hashed files beside
# release N's, so a document of N-1 keeps working while N is live. One release
# later they are gone: N+1 carries N, not N-1. A tab, a browser cache or a
# backend node still holding N-1's document then asks for chunks the Worker no
# longer has, and boots blank. With releases every half hour, "one release
# later" can be minutes.
#
# This puts every hashed file of the LIVE release that the new release does not
# ship itself into the R2 bucket `mention-web-static`, at the moment the new
# release replaces it. The bucket's lifecycle rule deletes an object 7 days
# after its upload (oxy-infra runbook 61), so a file stays fetchable for at
# least 7 days after the deploy that retired it. The shell Worker serves from
# the bucket only what its own assets do not have (`packages/frontend/worker/index.js`).
#
# Uploaded through R2's S3 API, not `wrangler r2 object put`: a release retires
# about 2,600 files, and one Cloudflare API call per file would exceed the API's
# 1,200 requests per 5 minutes that every deploy on the account shares. The S3
# key pair is the deploy token's own, as Cloudflare defines it for an API token
# with R2 permissions: access key id = the token's id, secret = SHA-256 of the
# token. No new credential.
#
# Best-effort, like the carry: a failure is a warning, never a failed release.
# Old documents then lose their chunks one release later, as before.
#
# Usage: archive-retired-static.sh <dist-dir> <live-static-dir>
#   live-static-dir is what capture-live-static.sh wrote (`_expo/static/…`,
#   `assets/…`), read BEFORE the carry copies it into dist-dir.
#   CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID: the deploy's own.
#   R2_BUCKET (default mention-web-static).
set -uo pipefail

dist="${1:?usage: archive-retired-static.sh <dist-dir> <live-static-dir>}"
live="${2:?usage: archive-retired-static.sh <dist-dir> <live-static-dir>}"
bucket="${R2_BUCKET:-mention-web-static}"
token="${CLOUDFLARE_API_TOKEN:-}"
account="${CLOUDFLARE_ACCOUNT_ID:-}"

warn() {
  echo "::warning::$1 The files this release retires are not kept in R2; documents of the previous release lose them at the next release, as before."
  exit 0
}

stage="$(mktemp -d)"
trap 'rm -rf -- "$stage"' EXIT

# Hard links, not copies: the stage is a view of files already on disk.
retired=0
for tree in _expo/static assets; do
  [[ -d "$live/$tree" ]] || continue
  while IFS= read -r -d '' file; do
    rel="$tree/${file#./}"
    [[ -e "$dist/$rel" ]] && continue
    mkdir -p "$stage/$(dirname "$rel")"
    ln "$live/$rel" "$stage/$rel" 2>/dev/null || cp "$live/$rel" "$stage/$rel"
    retired=$((retired + 1))
  done < <(cd "$live/$tree" && find . -type f -print0)
done

if ((retired == 0)); then
  echo "::notice::The live release has no hashed file this release does not ship; nothing to keep."
  exit 0
fi

[[ -n "$token" && -n "$account" ]] || warn "CLOUDFLARE_API_TOKEN or CLOUDFLARE_ACCOUNT_ID is empty."
command -v aws >/dev/null || warn "The AWS CLI is not installed on this runner."

# The deploy token is account-owned (the org secret); a user-owned token
# answers on /user. The header goes in on stdin, never on a command line.
token_id=""
for path in "accounts/$account/tokens/verify" "user/tokens/verify"; do
  verify="$(printf 'Authorization: Bearer %s\n' "$token" |
    curl --silent --show-error --max-time 30 --retry 3 --retry-all-errors --header @- \
      "https://api.cloudflare.com/client/v4/$path")" || verify=""
  token_id="$(jq -r 'select(.success == true) | .result.id // empty' <<<"$verify" 2>/dev/null)"
  [[ -n "$token_id" ]] && break
done
[[ -n "$token_id" ]] || warn "The deploy token's id could not be read (tokens/verify)."

export AWS_ACCESS_KEY_ID="$token_id"
AWS_SECRET_ACCESS_KEY="$(printf '%s' "$token" | sha256sum | cut -d' ' -f1)"
export AWS_SECRET_ACCESS_KEY
export AWS_DEFAULT_REGION=auto
# R2 does not take the CRC64 checksums AWS CLI v2 sends by default.
export AWS_REQUEST_CHECKSUM_CALCULATION=when_required
export AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
endpoint="https://$account.r2.cloudflarestorage.com"

# `cp`, never `sync`: a file already in the bucket from an earlier release must
# be written again, so its 7 days start now. Scripts and stylesheets get their
# type stated (a browser refuses a script served as anything else); fonts and
# images take the CLI's guess from the extension.
put() {
  aws s3 cp "$stage" "s3://$bucket/" --recursive --endpoint-url "$endpoint" --only-show-errors \
    --cache-control 'public, max-age=31536000, immutable' "$@"
}
put --exclude '*' --include '*.js' --content-type 'application/javascript; charset=utf-8' &&
  put --exclude '*' --include '*.css' --content-type 'text/css; charset=utf-8' &&
  put --exclude '*.js' --exclude '*.css' ||
  warn "The upload to R2 bucket $bucket failed."

echo "Kept $retired retired file(s) of the live release in R2 bucket $bucket for 7 days."
