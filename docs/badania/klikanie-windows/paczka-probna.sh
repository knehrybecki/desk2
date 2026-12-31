#!/bin/bash
# Puts HEAD plus the trial workflow on test/klikanie-windows, without touching the working branch.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
test -z "$(git status --porcelain)" || { echo "not committed"; exit 1; }
export GIT_INDEX_FILE=$(mktemp -u)
git read-tree HEAD
blob=$(git hash-object -w docs/badania/klikanie-windows/paczka-probna.yml)
git update-index --add --cacheinfo 100644,$blob,.github/workflows/klikanie-windows.yml
c=$(printf 'test: trial package of clicking on Windows (temporary branch)\n\nCo-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>\n' | git commit-tree $(git write-tree) -p HEAD)
git push --force-with-lease public $c:refs/heads/test/klikanie-windows 2>&1 | tail -4
echo "commit $c"
