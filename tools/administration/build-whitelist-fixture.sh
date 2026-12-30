#!/bin/sh
set -eu
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
mkdir -p "$stage/java" "$stage/metadata" build/administration
tools/node_modules/.bin/esbuild tools/administration/whitelist-live.mjs \
  --bundle --platform=node --format=esm --outfile="$stage/whitelist-live.mjs"
cp src/main/java/org/worldspeaker/administration/*.java "$stage/java/"
cp src/main/java/org/worldspeaker/administration/mixin/*.java "$stage/java/"
cp tools/administration/minecraft/fabric.mod.json tools/administration/minecraft/worldspeaker.administration.mixins.json "$stage/metadata/"
cp tools/administration/run_whitelist_fixture.py "$stage/"
archive=whitelist-fixture.tar.gz
if [ "${1:-}" = scheduling ] || [ "${1:-}" = conversation ]; then
  tools/node_modules/.bin/esbuild tools/administration/scheduling-live.mjs \
    --bundle --platform=node --format=esm --outfile="$stage/scheduling-live.mjs"
  archive=scheduling-fixture.tar.gz
  if [ "${1:-}" = conversation ]; then
    tools/node_modules/.bin/esbuild tools/administration/conversation-live.mjs \
      --bundle --platform=node --format=esm --outfile="$stage/conversation-live.mjs"
    archive=conversation-fixture.tar.gz
  fi
fi
if [ "${1:-}" = gamerule ]; then
  tools/node_modules/.bin/esbuild tools/administration/gamerule-live.mjs \
    --bundle --platform=node --format=esm --outfile="$stage/gamerule-live.mjs"
  archive=gamerule-fixture.tar.gz
fi
if [ "${1:-}" = player ] || [ "${1:-}" = world ] || [ "${1:-}" = moderation ] || [ "${1:-}" = admission ] || [ "${1:-}" = configuration ] || [ "${1:-}" = cross-host ] || [ "${1:-}" = maintenance ] || [ "${1:-}" = maintenance-jobs ] || [ "${1:-}" = world-save ]; then
  mkdir "$stage/fixture-metadata"
  cp tools/administration/minecraft/PlayerFixture.java "$stage/java/"
  cp tools/administration/minecraft/player-fixture.fabric.mod.json "$stage/fixture-metadata/fabric.mod.json"
  tools/node_modules/.bin/esbuild tools/administration/player-live.mjs \
    --bundle --platform=node --format=esm --outfile="$stage/player-live.mjs"
  archive=player-fixture.tar.gz
  if [ "${1:-}" = world-save ]; then
    tools/node_modules/.bin/esbuild tools/administration/world-save-live.mjs \
      --bundle --platform=node --format=esm --outfile="$stage/world-save-live.mjs"
    tools/node_modules/.bin/esbuild tools/administration/world-save-live-worker.mjs \
      --bundle --platform=node --format=esm --outfile="$stage/world-save-live-worker.mjs"
    chmod 600 "$stage/world-save-live-worker.mjs"
    archive=world-save-fixture.tar.gz
  fi
  if [ "${1:-}" = maintenance-jobs ]; then
    tools/node_modules/.bin/esbuild tools/administration/maintenance-jobs-live.mjs \
      --bundle --platform=node --format=esm --outfile="$stage/maintenance-jobs-live.mjs"
    tools/node_modules/.bin/esbuild tools/administration/maintenance-job-live-worker.mjs \
      --bundle --platform=node --format=esm --outfile="$stage/maintenance-job-live-worker.mjs"
    chmod 600 "$stage/maintenance-job-live-worker.mjs"
    archive=maintenance-jobs-fixture.tar.gz
  fi
  if [ "${1:-}" = maintenance ]; then
    tools/node_modules/.bin/esbuild tools/administration/maintenance-live.mjs \
      --bundle --platform=node --format=esm --outfile="$stage/maintenance-live.mjs"
    archive=maintenance-fixture.tar.gz
  fi
  if [ "${1:-}" = cross-host ]; then
    touch "$stage/cross-host.fixture"
    archive=cross-host-fixture.tar.gz
  fi
  if [ "${1:-}" = configuration ]; then
    tools/node_modules/.bin/esbuild tools/administration/configuration-live.mjs \
      --bundle --platform=node --format=esm --outfile="$stage/configuration-live.mjs"
    archive=configuration-fixture.tar.gz
  fi
  if [ "${1:-}" = admission ]; then
    tools/node_modules/.bin/esbuild tools/administration/distributed-live.mjs \
      --bundle --platform=node --format=esm --define:WS_ADMIN_SERVICE_LIBRARY=true --outfile="$stage/distributed-live.mjs"
    archive=admission-fixture.tar.gz
  fi
  if [ "${1:-}" = moderation ]; then
    tools/node_modules/.bin/esbuild tools/administration/moderation-live.mjs \
      --bundle --platform=node --format=esm --outfile="$stage/moderation-live.mjs"
    archive=moderation-fixture.tar.gz
  fi
  if [ "${1:-}" = world ]; then
    tools/node_modules/.bin/esbuild tools/administration/world-live.mjs \
      --bundle --platform=node --format=esm --outfile="$stage/world-live.mjs"
    archive=world-fixture.tar.gz
  fi
fi
COPYFILE_DISABLE=1 tar -czf "build/administration/$archive" -C "$stage" .
