#!/usr/bin/env sh
set -eu

cd "$(dirname "$0")/.."
git pull --ff-only
docker compose -f compose.yaml -f compose.production.yaml config --quiet
docker compose -f compose.yaml -f compose.production.yaml up -d --build --wait db api frontend proxy
