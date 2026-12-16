#!/usr/bin/env bash
# Run the Jev suite against an OWNED synthetic PostgreSQL cluster, and nowhere
# else. Every identity value is explicit; there are no defaults:
#
#   JEV_TEST_DATA=/tmp/.../data JEV_TEST_SOCKET=/tmp/.../socket JEV_TEST_PORT=5432 \
#   JEV_TEST_DATABASE=<named base> JEV_TEST_USER=<role> scripts/test-jev-owned-pg.sh
#
# Order matters: the variables are checked first, then the cluster on disk, then
# postgres-js's resolved options for the named base and for the `postgres`
# maintenance database the shared test harness rewrites to, then SHOW
# data_directory/listen_addresses on those same clients. Only then does Vitest
# start. See docs/jev-shadow-evaluation.md.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="/home/nate/.bun/bin:/home/nate/.nvm/versions/node/v24.21.0/bin:$PATH"

missing=()
for name in JEV_TEST_DATA JEV_TEST_SOCKET JEV_TEST_PORT JEV_TEST_DATABASE JEV_TEST_USER; do
  [[ -n "${!name:-}" ]] || missing+=("$name")
done
if (( ${#missing[@]} > 0 )); then
  echo "Refusing to run: required owned-cluster variables are unset: ${missing[*]}" >&2
  exit 2
fi

# Hostless url + explicit PG* routing. postgres-js uses PGHOST only when the url
# names no host; jevOwnedPg.mjs refuses a hostname and every ?host=-style parameter.
export PGHOST="$JEV_TEST_SOCKET" PGPORT="$JEV_TEST_PORT"
export PGUSER="$JEV_TEST_USER" PGUSERNAME="$JEV_TEST_USER"
unset PGDATABASE PGHOSTADDR PGSERVICE
export TEST_DATABASE_URL="postgres:///$JEV_TEST_DATABASE"
export DATABASE_URL="$TEST_DATABASE_URL"

node scripts/lib/jevOwnedPgProof.mjs

cd packages/backend
node ../../node_modules/vitest/vitest.mjs run --maxWorkers=2 \
  src/__tests__/jevOwnedPg.test.ts \
  src/__tests__/services/jevSdk.test.ts \
  src/__tests__/services/jevShadow.test.ts \
  src/__tests__/db/postEvaluationRepository.test.ts \
  src/__tests__/services/postClassification.test.ts \
  src/__tests__/db/protectedColumns.test.ts \
  src/__tests__/db/schemaInvariants.test.ts \
  src/__tests__/adminDeletionPreflight.test.ts \
  src/__tests__/services/postDeletionCascade.test.ts \
  src/__tests__/services/postCascadeResidue.test.ts \
  src/__tests__/services/channelCascadeCoverage.test.ts \
  src/__tests__/services/channelDeletionService.test.ts \
  src/__tests__/services/accountErasure.test.ts \
  src/__tests__/services/accountErasureCoverage.test.ts
