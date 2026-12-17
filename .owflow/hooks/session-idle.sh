#!/usr/bin/env bash
set -euo pipefail

if ! root="$(git rev-parse --show-toplevel 2>&1)"; then
  echo "session-idle: cannot resolve repository root (git error or not a repository)" >&2
  printf '%s\n' "$root" >&2
  exit 1
fi

if ! cd "$root"; then
  echo "session-idle: cannot enter repository root: $root" >&2
  exit 1
fi

if git diff --quiet HEAD -- src package.json README.md LICENSE; then
  exit 0
fi

bun run prettify
bun run build
