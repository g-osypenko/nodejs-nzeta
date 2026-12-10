#!/bin/sh
# Deploys a branch (default: the one checked out) on the VPS: pull → build → migrations → restart.
#   /srv/nzeta/src/deploy/vps/update.sh            the current branch
#   /srv/nzeta/src/deploy/vps/update.sh main       switch to main first
set -eu
cd /srv/nzeta/src
DC=deploy/vps/dc

git fetch --quiet origin
if [ "$#" -gt 0 ]; then git checkout --quiet "$1"; fi
git pull --quiet --ff-only
GIT_COMMIT=$(git rev-parse HEAD)
export GIT_COMMIT
echo "deploying $(git rev-parse --abbrev-ref HEAD) $GIT_COMMIT"

$DC build app
$DC up -d --wait db
# Zero-downtime migration phases (ADR 0007), each its own step, before the new version starts.
for phase in schema data indexes; do
  $DC run --rm --no-deps app node dist/shared/db/migrate.js --phase="$phase"
done
$DC up -d --wait

# The new version answers with its own commit.
got=$($DC exec -T app wget -qO- http://127.0.0.1:3000/version)
case "$got" in
  *"$GIT_COMMIT"*) echo "ok: $got" ;;
  *) echo "the app reports another version: $got" >&2; exit 1 ;;
esac
$DC exec -T app wget -qO- http://127.0.0.1:3000/health && echo
docker image prune -f >/dev/null
