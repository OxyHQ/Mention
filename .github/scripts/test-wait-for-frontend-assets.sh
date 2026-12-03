#!/usr/bin/env bash
set -euo pipefail

script="$(cd "$(dirname "$0")" && pwd)/wait-for-frontend-assets.sh"
work="$(mktemp -d)"
server_pid=""
trap '[[ -n "$server_pid" ]] && kill "$server_pid" 2>/dev/null || true; rm -rf "$work"' EXIT

fail() { echo "FAIL: $1" >&2; exit 1; }

site="$work/site"
mkdir -p "$site/_expo/static/js/web" "$site/_expo/static/css"
cat >"$work/index.html" <<'HTML'
<html><link href="/_expo/static/css/global-aaaa.css"><script src="/_expo/static/js/web/__common-bbbb.js"></script><script src="/_expo/static/js/web/entry-cccc.js"></script><script src="/_expo/static/js/web/[name]-dddd.js"></script></html>
HTML
echo "body{}" >"$site/_expo/static/css/global-aaaa.css"
echo "common" >"$site/_expo/static/js/web/__common-bbbb.js"

port=18766
python3 -m http.server "$port" --bind 127.0.0.1 --directory "$site" >/dev/null 2>&1 &
server_pid=$!
for _ in $(seq 1 50); do curl -s "http://127.0.0.1:$port/" >/dev/null && break; sleep 0.1; done

export ROUNDS=3 INTERVAL=0.2

# One file is missing: it gives up within the timeout, with a non-zero exit.
if TIMEOUT=2 bash "$script" "http://127.0.0.1:$port" "$work/index.html" >/dev/null 2>&1; then
  fail "passed while a named chunk was missing"
fi

# Only a route chunk is missing: its name is waited for like any other.
echo "entry" >"$site/_expo/static/js/web/entry-cccc.js"
if TIMEOUT=2 bash "$script" "http://127.0.0.1:$port" "$work/index.html" >/dev/null 2>&1; then
  fail "passed while a named route chunk was missing"
fi

# All present: passes after the required streak.
echo "route" >"$site/_expo/static/js/web/[name]-dddd.js"
TIMEOUT=10 bash "$script" "http://127.0.0.1:$port" "$work/index.html" >/dev/null || fail "did not pass once every chunk was served"

# A chunk that answers HTML (the SPA fallback of a location still on the
# previous version) is not served.
cat >"$work/html-handler.py" <<'PY'
import http.server, sys
class H(http.server.SimpleHTTPRequestHandler):
    def guess_type(self, path):
        return 'text/html' if path.endswith('entry-cccc.js') else super().guess_type(path)
http.server.test(HandlerClass=lambda *a, **k: H(*a, directory=sys.argv[2], **k), port=int(sys.argv[1]), bind='127.0.0.1')
PY
kill "$server_pid"; wait "$server_pid" 2>/dev/null || true
python3 "$work/html-handler.py" "$port" "$site" >/dev/null 2>&1 &
server_pid=$!
for _ in $(seq 1 50); do curl -s "http://127.0.0.1:$port/" >/dev/null && break; sleep 0.1; done
if TIMEOUT=2 bash "$script" "http://127.0.0.1:$port" "$work/index.html" >/dev/null 2>&1; then
  fail "took an HTML fallback for a chunk"
fi

# A document naming nothing proves nothing.
echo "<html></html>" >"$work/empty.html"
if bash "$script" "http://127.0.0.1:$port" "$work/empty.html" >/dev/null 2>&1; then
  fail "passed for a document that names no chunk"
fi

echo "wait-for-frontend-assets: all cases passed"
