#!/usr/bin/env sh
set -eu

cd "$(dirname "$0")/.."
mkdir -p backend-node/tmp
exec 9>backend-node/tmp/update.lock
flock -n 9 || exit 0
git fetch origin main
test -z "$(git status --porcelain)"
revision="$(git rev-parse origin/main)"
deployed="$(cat backend-node/tmp/deployed-revision 2>/dev/null || true)"
if [ "$revision" = "$deployed" ]; then
    exit 0
fi
git merge-base --is-ancestor HEAD "$revision"
git merge --ff-only origin/main
npm --prefix backend-node ci --omit=dev
npm --prefix frontend ci
npm --prefix frontend run build
touch backend-node/tmp/restart.txt
printf '%s\n' "$revision" >backend-node/tmp/deployed-revision
