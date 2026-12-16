#!/bin/sh
# Run from the repo root with Node 24.22.1 and the built plugin tarball.
set -eu
umask 077
export WS_SOURCE=$(pwd -P)
archive="$WS_SOURCE/companion/native/worldspeaker-openclaw-channel-0.1.0-dev.1.tgz"
test -f "$archive"
work=$(mktemp -d "${TMPDIR:-/tmp}/ws-discord.XXXXXXXX")
work=$(cd "$work" && pwd -P)
cleanup() { rm -rf -- "$work"; }
trap cleanup EXIT
cp tools/native-check/discord.mjs "$work/"
npm install --prefix "$work" --ignore-scripts --no-audit --no-fund openclaw@2026.12.4 @openclaw/discord@2026.12.4 "$archive"
for mode in open restricted; do
  export HOME="$work/$mode"
  mkdir "$HOME"
  export OPENCLAW_STATE_DIR="$HOME/state" OPENCLAW_CONFIG_PATH="$HOME/config.json"
  node "$work/discord.mjs" "$mode"
done
