#!/usr/bin/env bash

# Offline cases for deploy-web-dependencies.sh, with `gh` stubbed: the heads it reads and the release it last recorded.
# `--moved` is what deploy-web.yml's scope asks on every CI pass of main (GitHub runs this repository's schedules hours
# late): it must say "moved" when a head or the compiler release differs from `deployed/web-deps`, "nothing" when none does, read
# the lines from the environment when deploy-web.yml gives them (its scope checks out no workflows), take Bloom from the package
# (never from Bloom's main), and never dispatch.

set -euo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/deploy-web-dependencies.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
failures=0
a=$(printf 'a%.0s' {1..40})

mkdir -p "$work/bin"
cat >"$work/bin/gh" <<'STUB'
#!/usr/bin/env bash
echo "$*" >>"$GH_LOG"
case "$*" in
  "api repos/OxyHQ/Bloom/"*) echo "Bloom's main was read" >&2; exit 9 ;;
  "api repos/OxyHQ/"*"/commits/"*) echo "$OTHER_HEAD" ;;
  "api repos/OxyHQ/Mention/git/ref/tags/deployed/web-deps"*) echo tagsha ;;
  "api repos/OxyHQ/Mention/git/tags/tagsha"*) echo "$BUILT" ;;
  "workflow run"*) echo dispatched ;;
  *) echo "unexpected gh $*" >&2; exit 9 ;;
esac
STUB
chmod +x "$work/bin/gh"

check() {
  local name="$1" expected="$2" bloom="$3"
  local status=0
  : >"$work/gh.log"
  mkdir -p "$work/packages/frontend/toolchain"
  printf '{"dependencies":{"@oxy.so/bloom-language-compiler":"%s"}}\n' "$bloom" >"$work/packages/frontend/toolchain/package.json"
  (cd "$work" && env -i PATH="$work/bin:$PATH" HOME="$HOME" GH_LOG="$work/gh.log" GITHUB_REPOSITORY=OxyHQ/Mention \
    OXY_REF=bloom GEMIES_REF=bloom ALLO_REF=main CLARITY_REF=main \
    OTHER_HEAD="$a" BUILT="Bloom=2.3.0 oxy=$a Gemies=$a Allo=$a Clarity=$a" \
    bash "$script" --moved >/dev/null 2>&1) || status=$?
  if [[ "$status" != "$expected" ]]; then
    echo "FAIL: $name: exit $status, expected $expected"
    failures=$((failures + 1))
  fi
  if grep -q "workflow run" "$work/gh.log"; then
    echo "FAIL: $name: --moved dispatched a release"
    failures=$((failures + 1))
  fi
  if [[ "$expected" != 2 ]] && ! grep -q "api repos/OxyHQ/oxy/commits/bloom" "$work/gh.log"; then
    echo "FAIL: $name: the lines were not read from the environment"
    failures=$((failures + 1))
  fi
}

check "a changed compiler release deploys" 0 "2.3.1"
check "nothing moved holds" 1 "2.3.0"
check "a floating compiler version fails closed" 2 "^2.3.0"

if [[ "$failures" -gt 0 ]]; then
  exit 1
fi
echo "deploy-web-dependencies.sh: ok"
