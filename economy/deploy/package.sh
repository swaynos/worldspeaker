#!/usr/bin/env bash
# Run from the repository root. Keep operator code separate from private workspace data.
set -euo pipefail
export COPYFILE_DISABLE=1
tar czf "${1:?output archive required}" economy/deploy economy/fixtures/scenarios.mjs economy/schemas \
  economy/src/{admin,config,config-writer,typed-policy,core,rational,operator,player-assessment,repository-assessment}.mjs
