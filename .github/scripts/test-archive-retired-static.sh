#!/usr/bin/env bash
set -euo pipefail

script="$(cd "$(dirname "$0")" && pwd)/archive-retired-static.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

fail() { echo "FAIL: $1" >&2; exit 1; }

# Fakes: `curl` answers tokens/verify, `aws` records each call and the files it
# was handed (the stage is gone once the script exits).
bin="$work/bin"
mkdir -p "$bin"
cat >"$bin/curl" <<'SH'
#!/usr/bin/env bash
echo "$*" >>"$FAKE_LOG/curl"
[[ "${FAKE_VERIFY:-ok}" == ok ]] && echo '{"success":true,"result":{"id":"tok-id-1","status":"active"}}' || echo '{"success":false}'
SH
cat >"$bin/aws" <<'SH'
#!/usr/bin/env bash
echo "args: $* | key=$AWS_ACCESS_KEY_ID secret=$AWS_SECRET_ACCESS_KEY region=$AWS_DEFAULT_REGION checksum=$AWS_REQUEST_CHECKSUM_CALCULATION" >>"$FAKE_LOG/aws"
(cd "$3" && find . -type f | sort) >>"$FAKE_LOG/aws-files"
exit "${FAKE_AWS_EXIT:-0}"
SH
chmod +x "$bin/curl" "$bin/aws"

setup() {
  rm -rf "$work/dist" "$work/live" "$work/log"
  mkdir -p "$work/log" "$work/dist/_expo/static/js/web" "$work/live/_expo/static/js/web" "$work/live/_expo/static/css" "$work/live/assets/fonts"
  echo new >"$work/dist/_expo/static/js/web/entry-new.js"
  echo shared >"$work/dist/_expo/static/js/web/shared-1111.js"
  echo shared >"$work/live/_expo/static/js/web/shared-1111.js"
  echo old >"$work/live/_expo/static/js/web/entry-old.js"
  echo old >"$work/live/_expo/static/css/global-old.css"
  echo font >"$work/live/assets/fonts/Inter.eeee.woff2"
}

run() {
  PATH="$bin:$PATH" FAKE_LOG="$work/log" CLOUDFLARE_API_TOKEN=secret-token CLOUDFLARE_ACCOUNT_ID=acct \
    bash "$script" "$work/dist" "$work/live"
}

# 1. Only what the new release does not ship goes up, with the token's own key pair.
setup
out="$(run)"
expected_secret="$(printf '%s' secret-token | sha256sum | cut -d' ' -f1)"
grep -q "key=tok-id-1 secret=$expected_secret region=auto checksum=when_required" "$work/log/aws" ||
  fail "the S3 key pair must be the token's id and the SHA-256 of the token"
grep -q 'accounts/acct/tokens/verify' "$work/log/curl" || fail "the token's id must come from tokens/verify"
grep -q -- '--endpoint-url https://acct.r2.cloudflarestorage.com' "$work/log/aws" || fail "wrong R2 endpoint"
grep -q ' s3://mention-web-static/ ' "$work/log/aws" || fail "wrong bucket"
[[ "$(grep -c '^args: s3 cp ' "$work/log/aws")" == 3 ]] || fail "expected three cp calls (js, css, the rest)"
grep -q -- "--include \*.js --content-type application/javascript; charset=utf-8" "$work/log/aws" || fail "scripts must be typed as JavaScript"
grep -q -- "--include \*.css --content-type text/css; charset=utf-8" "$work/log/aws" || fail "stylesheets must be typed as CSS"
grep -q -- "--cache-control public, max-age=31536000, immutable" "$work/log/aws" || fail "hashed files are immutable"
if grep -q -- ' sync ' "$work/log/aws"; then fail "sync would skip files already there and not restart their 7 days"; fi
files="$(LC_ALL=C sort -u "$work/log/aws-files")"
[[ "$files" == "$(printf '%s\n' ./_expo/static/css/global-old.css ./_expo/static/js/web/entry-old.js ./assets/fonts/Inter.eeee.woff2 | LC_ALL=C sort)" ]] ||
  fail "staged the wrong files: $files"
[[ "$out" == *"Kept 3 retired file(s)"* ]] || fail "missing the summary line: $out"
[[ -f "$work/live/_expo/static/js/web/entry-old.js" ]] || fail "the live capture must be left intact for the carry"

# 2. Nothing retired: no upload at all.
setup
rm -rf "$work/live/_expo/static/js/web/entry-old.js" "$work/live/_expo/static/css" "$work/live/assets"
out="$(run)"
[[ ! -e "$work/log/aws" ]] || fail "uploaded although nothing was retired"
[[ "$out" == *"nothing to keep"* ]] || fail "missing the nothing-to-keep notice"

# 3. No capture (first deploy, unreachable origin): a notice, no upload.
setup
rm -rf "$work/live"
mkdir -p "$work/live"
run >/dev/null || fail "an empty capture failed the release"
[[ ! -e "$work/log/aws" ]] || fail "uploaded from an empty capture"

# 4. Every failure is a warning and exit 0, never a failed release.
setup
out="$(FAKE_AWS_EXIT=1 run)" || fail "a failed upload failed the release"
[[ "$out" == *"::warning::The upload to R2 bucket mention-web-static failed."* ]] || fail "a failed upload must warn: $out"
setup
out="$(FAKE_VERIFY=no run)" || fail "an unreadable token id failed the release"
[[ "$out" == *"::warning::The deploy token's id could not be read"* ]] || fail "an unreadable token id must warn"
[[ ! -e "$work/log/aws" ]] || fail "uploaded without a key pair"
setup
out="$(PATH="$bin:$PATH" FAKE_LOG="$work/log" CLOUDFLARE_API_TOKEN='' CLOUDFLARE_ACCOUNT_ID=acct bash "$script" "$work/dist" "$work/live")" ||
  fail "a missing token failed the release"
[[ "$out" == *"::warning::CLOUDFLARE_API_TOKEN or CLOUDFLARE_ACCOUNT_ID is empty."* ]] || fail "a missing token must warn"

echo "archive-retired-static: all cases passed"
