#!/bin/sh
# Builds ~/Applications/Memoria.app and opens it at login. Pass the dashboard's options:
#   mac/build.sh --vault /path/to/vault --allow Career --inbox Inbox
set -eu
cd "$(dirname "$0")"
app="$HOME/Applications/Memoria.app"
login="$HOME/Library/LaunchAgents/local.memoria.login.plist"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# NODE can point to a specific Node.js.
node=${NODE:-$(command -v node)}
[ $# -gt 0 ] || { echo "Pass the dashboard's options, see the top of this file." >&2; exit 1; }

mkdir "$work/icon.iconset"
for size in 16 32 128 256 512; do
  sips -s format png -z $size $size ../src/web/icon.svg --out "$work/icon.iconset/icon_${size}x$size.png" >/dev/null
  sips -s format png -z $((size * 2)) $((size * 2)) ../src/web/icon.svg --out "$work/icon.iconset/icon_${size}x$size@2x.png" >/dev/null
done

osacompile -s -o "$work/Memoria.app" Memoria.applescript # -s keeps the app open until the user quits it
resources="$work/Memoria.app/Contents/Resources"
iconutil -c icns "$work/icon.iconset" -o "$resources/applet.icns"
rm -f "$resources/Assets.car"
info="$work/Memoria.app/Contents/Info.plist"
plutil -remove CFBundleIconName "$info" 2>/dev/null || true
plutil -replace CFBundleIdentifier -string local.memoria.app "$info"

plist="$resources/dashboard.plist"
plutil -create xml1 "$plist"
plutil -insert Label -string local.memoria.dashboard "$plist"
plutil -insert ProgramArguments -array "$plist"
for argument in "$node" "$(cd .. && pwd)/src/dashboard.ts" "$@"; do
  plutil -insert ProgramArguments -string "$argument" -append "$plist"
done
plutil -insert KeepAlive -bool true "$plist"
plutil -insert StandardOutPath -string "$HOME/Library/Logs/memoria-dashboard.log" "$plist"
plutil -insert StandardErrorPath -string "$HOME/Library/Logs/memoria-dashboard.log" "$plist"
codesign --force -s - "$work/Memoria.app" 2>/dev/null

mkdir -p "$HOME/Applications" "$HOME/Library/LaunchAgents"
rm -rf "$app"
mv "$work/Memoria.app" "$app"

plutil -create xml1 "$login"
plutil -insert Label -string local.memoria.login "$login"
plutil -insert ProgramArguments -json '["/usr/bin/open", "-g", "--env", "MEMORIA_LOGIN=1"]' "$login"
plutil -insert ProgramArguments -string "$app" -append "$login"
plutil -insert RunAtLoad -bool true "$login"
echo "Built $app"
