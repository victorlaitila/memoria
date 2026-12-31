#!/bin/bash
# Syncs the vault with the online version every day at 12:00 and at login, and replaces the Mac app. Pass the sync's options:
#   mac/install-sync.sh --vault /path/to/vault --sync https://address
# Sync by hand, and decide about conflicts, with ~/.config/memoria/sync. Run this again after an update.
set -euo pipefail
cd "$(dirname "$0")/.."
command="$HOME/.config/memoria/sync"
app="$HOME/.config/memoria/app"
plist="$HOME/Library/LaunchAgents/local.memoria.sync.plist"
log="$HOME/Library/Logs/memoria-sync.log"
user="gui/$(id -u)"

[ "$(git branch --show-current)" = main ] && [ -z "$(git status --porcelain -- src package.json package-lock.json)" ] || {
  echo 'Install only from main, without unfinished changes.' >&2
  exit 1
}

# NODE can point to a specific Node.js.
node=${NODE:-$(node -p process.execPath)}
[ $# -gt 0 ] || { echo "Pass the sync's options, see the top of this file." >&2; exit 1; }

mkdir -p "$(dirname "$command")" "$(dirname "$plist")"
# A copy, so that unfinished work in this folder never touches the real notes.
rm -rf "$app.new"
mkdir "$app.new"
cp -R src package.json node_modules "$app.new"
rm -rf "$app"
mv "$app.new" "$app"
{
  echo '#!/bin/bash'
  printf 'node=%q\n' "$node"
  # Without Node.js the sync can't tell that it has stopped.
  echo '[ -x "$node" ] || { osascript -e '\''display notification "The sync has stopped, because Node.js has moved. Ask Claude Code to install it again." with title "Memoria"'\''; exit 1; }'
  printf 'exec "$node"'
  printf ' %q' "$app/src/sync-mac.ts" "$@"
  echo ' "$@"'
} >"$command.new"
chmod 700 "$command.new"
mv "$command.new" "$command"

plutil -create xml1 "$plist"
plutil -insert Label -string local.memoria.sync "$plist"
plutil -insert ProgramArguments -array "$plist"
plutil -insert ProgramArguments -string "$command" -append "$plist"
plutil -insert ProgramArguments -string --background -append "$plist"
plutil -insert RunAtLoad -bool true "$plist"
plutil -insert StartCalendarInterval -json '{"Hour": 12, "Minute": 0}' "$plist"
plutil -insert StandardOutPath -string "$log" "$plist"
plutil -insert StandardErrorPath -string "$log" "$plist"

# The app syncs too, so it has to stop first.
pkill -f "^$HOME/Applications/Memoria.app/" || true
for job in dashboard login sync; do launchctl bootout "$user/local.memoria.$job" 2>/dev/null || true; done
rm -f "$HOME/Library/LaunchAgents/local.memoria.login.plist"

# macOS can need a moment to forget the earlier job.
for _ in $(seq 1 20); do
  launchctl bootstrap "$user" "$plist" 2>/dev/null && { echo "Installed. The log is $log"; exit 0; }
  sleep 0.5
done
echo "macOS didn't start the sync." >&2
exit 1
