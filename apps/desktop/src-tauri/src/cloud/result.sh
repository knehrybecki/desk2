#!/bin/sh
# Desk put this file in the copy it sent to the cloud. When a turn ends it prints the changes, so that Desk can
# fetch them with the conversation. It sends nothing anywhere and does nothing outside the cloud.
[ "$CLAUDE_CODE_REMOTE" = true ] || exit 0
cd "$CLAUDE_PROJECT_DIR" 2>/dev/null || exit 0
dir=$(git rev-parse --absolute-git-dir 2>/dev/null) || exit 0

if [ "$1" = start ]; then
  # What the changes are counted from. A container started again keeps the first answer.
  [ -s "$dir/desk-base" ] || git rev-parse 'HEAD^{tree}' > "$dir/desk-base"
  exit 0
fi

said=$(cat)
busy=0
case "$said" in *'"background_tasks":['[!]]*) busy=1 ;; esac
base=$(cat "$dir/desk-base" 2>/dev/null)
[ -n "$base" ] || base=$(git rev-parse "$(git rev-list --max-parents=0 HEAD | tail -n 1)^{tree}")
tmp=$(mktemp -d) || exit 0
trap 'rm -rf "$tmp"' EXIT

changes() {
  git diff --binary --full-index --no-color --no-ext-diff --no-textconv --no-renames "$base" "$1" -- . \
    ':(exclude).claude/settings.json' ':(exclude).claude/desk-result.sh' > "$tmp/diff"
}

# The files as they are now, committed or not, without what git ignores.
GIT_INDEX_FILE="$tmp/index"
export GIT_INDEX_FILE
git read-tree HEAD
git add -A -- . ':(exclude,glob)**/node_modules/**' 2>/dev/null
tree=$(git write-tree)
unset GIT_INDEX_FILE
changes "$tree"
if [ ! -s "$tmp/diff" ]; then
  # The work may be on a branch that is not checked out.
  for ref in $(git for-each-ref --sort=-committerdate --format='%(refname)' refs/heads); do
    changes "$ref"
    [ -s "$tmp/diff" ] && { tree=$(git rev-parse "$ref^{tree}"); break; }
  done
fi

rules=0
[ "$(git rev-parse -q --verify "$base:.claude/settings.json")" = "$(git rev-parse -q --verify "$tree:.claude/settings.json")" ] || rules=1
gzip -9 -n < "$tmp/diff" | base64 > "$tmp/out"
size=$(($(wc -c < "$tmp/out")))
sum=$(sha256sum < "$tmp/diff" | cut -d ' ' -f 1)
echo "DESK-RESULT base=$base sum=$sum size=$size busy=$busy rules=$rules"
[ "$size" -le "${DESK_RESULT_MOST:-3000000}" ] && cat "$tmp/out"
echo "DESK-RESULT-END"
