#!/bin/bash
# Has the reviewer agent look at a copy of the uncommitted change, so that other work can go on meanwhile.
set -euo pipefail
root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
copy=$(mktemp -d)
trap 'rm -rf "$copy"' EXIT
cd "$root"
git clone -q . "$copy/memoria"
git diff --binary HEAD >"$copy/change"
[ ! -s "$copy/change" ] || git -C "$copy/memoria" apply "$copy/change"
git ls-files --others --exclude-standard -z | rsync -a --from0 --files-from=- ./ "$copy/memoria/"
ln -s "$root/node_modules" "$copy/memoria/node_modules"
ln -s "$root/cloud/node_modules" "$copy/memoria/cloud/node_modules"
cd "$copy/memoria"
[ -n "$(git status --porcelain)" ] || { echo 'There is no uncommitted change to review.' >&2; exit 1; }
npm run --silent notes --prefix cloud
echo 'Review the uncommitted change.' | claude -p --agent reviewer --strict-mcp-config --allowedTools \
  'Read,Grep,Glob,Bash(git diff:*),Bash(git status:*),Bash(git log:*),Bash(git show:*),Bash(npm test:*),Bash(npm run typecheck:*)'
