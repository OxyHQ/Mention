#!/usr/bin/env bash
# Reads log lines on stdin and writes them with every secret-looking value replaced (read-backend-logs.yml): bearer and
# JWT tokens, FCM device tokens, emails, AWS keys, long hex or base64 runs, and the values of JSON keys or key=value
# pairs whose name says token, secret, password, key, authorization, cookie or signature. A line is kept, never dropped,
# so the shape of what happened stays readable.
set -euo pipefail
perl -pe '
  s/\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]{8,}/$1 [redacted]/gi;
  s/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/[jwt]/g;
  s/\b[A-Za-z0-9_-]{20,}:APA91[A-Za-z0-9_-]{20,}/[fcm-token]/g;
  s/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/[email]/g;
  s/\b(AKIA|ASIA)[A-Z0-9]{16}\b/[aws-key]/g;
  s/("[A-Za-z0-9_-]*(?:token|secret|password|passwd|apikey|api_key|key|authorization|cookie|signature|credential)[A-Za-z0-9_-]*"\s*:\s*)"[^"]*"/$1"[redacted]"/gi;
  s/\b([A-Za-z0-9_-]*(?:token|secret|password|passwd|apikey|api_key|authorization|cookie|signature|credential)[A-Za-z0-9_-]*)=([^\s&"]+)/$1=[redacted]/gi;
  s/\b[0-9a-f]{40,}\b/[hex]/gi;
  s/\b[A-Za-z0-9+\/]{60,}={0,2}/[base64]/g;
'
