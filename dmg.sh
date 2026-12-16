#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
app="${1:-$PWD/build/Trio.app}"
dest="${2:-$PWD/build}"
codesign --verify --strict "$app"
version="$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")"
arch="$(lipo -archs "$app/Contents/MacOS/Trio" | tr ' ' '-')"
name="Trio-$version-$arch.dmg"
mkdir -p "$dest"
stage="$(mktemp -d "${TMPDIR:-/tmp}/trio-dmg.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
ditto --noextattr --norsrc --noacl "$app" "$stage/Trio.app"
ln -s /Applications "$stage/Applications"
codesign --verify --strict "$stage/Trio.app"
hdiutil create -volname Trio -srcfolder "$stage" -fs HFS+ -format UDZO "$dest/$name"
hdiutil verify "$dest/$name"
(cd "$dest" && shasum -a 256 "$name" > "$name.sha256" && cat "$name.sha256")
