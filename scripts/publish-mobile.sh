#!/bin/bash
# Puts the built phone apps into a draft release of their own: publish-mobile.sh <tag> <folder> <notes file>
# It never changes a release that is already published.
set -euo pipefail
TAG="$1"
FOLDER="$2"
NOTES="$3"

if DRAFT="$(gh release view "$TAG" --json isDraft --jq '.isDraft' 2>/dev/null)"; then
  if [ "$DRAFT" != true ]; then
    echo "Refusing to change an already published release" >&2
    exit 1
  fi
else
  # Always a prerelease: GitHub's "latest" release must stay the one of the desktop app, whose updater reads it.
  gh release create "$TAG" --draft --prerelease --target "$GITHUB_SHA" \
    --title "desk mobile ${TAG#mobile-}" --notes-file "$NOTES"
fi
gh release upload "$TAG" "$FOLDER"/* --clobber
