#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export MACOSX_DEPLOYMENT_TARGET=13.0
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/target}"
# Avoid embedding user and build directories in Rust panic locations.
export RUSTFLAGS="--remap-path-prefix=$HOME=/build ${RUSTFLAGS:-} --remap-path-prefix=$PWD=/src"
app="${1:-$PWD/build/Trio.app}"
if [[ "$(basename "$app")" != "Trio.app" ]]; then
  echo "请指定以 Trio.app 结尾的打包路径" >&2
  exit 1
fi
cargo build --release --locked
dir="$CARGO_TARGET_DIR/trio-icons"
mkdir -p "$dir/Trio.iconset" "$app/Contents/MacOS" "$app/Contents/Resources"
xcrun clang -fobjc-arc -framework AppKit -framework Foundation native/Icon.m -o "$dir/generate"
"$dir/generate" "$dir/Trio.iconset"
iconutil -c icns -o "$app/Contents/Resources/Trio.icns" "$dir/Trio.iconset"
cp native/Info.plist "$app/Contents/Info.plist"
cp ui/vendor/LICENSE ui/vendor/ThirdPartyNotices.txt ui/vendor/YAML-LICENSE "$app/Contents/Resources/"
install -S -m 755 "$CARGO_TARGET_DIR/release/trio" "$app/Contents/MacOS/Trio"
plutil -lint "$app/Contents/Info.plist"
codesign --force --sign - --identifier local.trio.desktop "$app"
codesign --verify --strict --verbose=2 "$app"
printf "Built %s\n" "$app"
