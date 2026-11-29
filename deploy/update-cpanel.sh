#!/usr/bin/env sh
set -eu

cd "$(dirname "$0")/.."
mkdir -p backend-node/tmp
exec 9>backend-node/tmp/update.lock
flock -n 9 || exit 0
git fetch origin main
if [ -n "$(git status --porcelain)" ]; then
    git status --short >&2
    exit 1
fi
revision="$(git rev-parse origin/main)"
deployed="$(cat backend-node/tmp/deployed-revision 2>/dev/null || true)"
if [ "$revision" = "$deployed" ]; then
    exit 0
fi
git merge-base --is-ancestor HEAD "$revision"
git merge --ff-only origin/main
if [ -L backend-node/node_modules ]; then
    npm --prefix backend-node install --omit=dev --no-package-lock
else
    npm --prefix backend-node ci --omit=dev
fi
npm --prefix frontend ci --include=dev
npm --prefix frontend run build
touch backend-node/tmp/restart.txt
printf '%s\n' "$revision" >backend-node/tmp/deployed-revision
