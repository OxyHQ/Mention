#!/usr/bin/env bash
# What read-backend-logs.yml prints passes through redact-log-lines.sh: no token, email or key survives, and the
# line around it does.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
redact() { printf '%s\n' "$1" | bash "$here/redact-log-lines.sh"; }
expect() {
  local got
  got="$(redact "$1")"
  if [ "$got" != "$2" ]; then
    echo "redact-log-lines: '$1' gave '$got', expected '$2'" >&2
    exit 1
  fi
}
expect 'Authorization: Bearer abcdefghijklmnop.qrs' 'Authorization: Bearer [redacted]'
expect '{"token":"f1:APA91bHXYZabcdefghijklmnopqrstuv","userId":"u1"}' '{"token":"[redacted]","userId":"u1"}'
expect 'push to dQw4w9WgXcQ-abcdefghijk:APA91bHabcdefghijklmnopqrstuvwxyz' 'push to [fcm-token]'
expect 'mail ana@example.com ok' 'mail [email] ok'
# The fixtures that look like credentials are assembled here, so the secret scan never reads one in this file.
aws_key="AKIA""ABCDEFGHIJKLMNOP"
expect "key $aws_key used" 'key [aws-key] used'
expect '{"apiSecret":"s3cr3t","level":"info"}' '{"apiSecret":"[redacted]","level":"info"}'
expect 'GET /x?access_token=abc123&x=1' 'GET /x?access_token=[redacted]&x=1'
jwt="eyJ""hbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4fw"
expect "jwt $jwt" 'jwt [jwt]'
expect '[Push] Disabled invalid push tokens: 1' '[Push] Disabled invalid push tokens: 1'
expect '[Notifications] DELIVERY DECISION UNAVAILABLE: rows written' '[Notifications] DELIVERY DECISION UNAVAILABLE: rows written'
echo "redact-log-lines: ok"
