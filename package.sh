#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export MACOSX_DEPLOYMENT_TARGET=13.0
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/target}"
# Avoid embedding user and build directories in Rust panic locations.
export RUSTFLAGS="--remap-path-prefix=$HOME=/build ${RUSTFLAGS:-} --remap-path-prefix=$PWD=/src"
# Keep the personal signing identity out of public builds. Fail closed on a
# missing or ambiguous local identity instead of silently reverting to ad hoc.
signer=-
sign_args=(--identifier local.trio.desktop)
default_app="$PWD/build/Trio.app"
if [[ "${1:-}" == --local ]]; then
  shift
  default_app="$PWD/build/local/Trio.app"
  keychain="$HOME/Library/Keychains/login.keychain-db"
  if ! signer="$(/usr/bin/security find-certificate -a -c 'Trio Local Code Signing' -Z "$keychain" |
    awk '/^SHA-1 hash:/{print $3}')" || [[ ! "$signer" =~ ^[0-9A-Fa-f]{40}$ ]]; then
    echo '登录钥匙串中找不到唯一的 Trio Local Code Signing 证书，已停止本机打包。' >&2
    exit 1
  fi
  sign_args+=(--keychain "$keychain" --timestamp=none)
fi
app="${1:-$default_app}"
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
# The linker can add absolute object paths in N_OSO even with Rust path remapping.
xcrun strip -S "$app/Contents/MacOS/Trio"
if LC_ALL=C grep -aFq -e "$HOME/" -e "$PWD/" -e '/Users/' -e '/private/var/folders/' "$app/Contents/MacOS/Trio"; then
  echo "可执行文件仍包含本机构建路径，已停止打包。" >&2
  exit 1
fi
plutil -lint "$app/Contents/Info.plist"
codesign --force --sign "$signer" "${sign_args[@]}" "$app"
codesign --verify --strict --verbose=2 "$app"
if [[ "$signer" != - ]]; then
  requirement="identifier \"local.trio.desktop\" and certificate leaf = H\"$signer\""
  codesign --verify --strict -R="$requirement" "$app"
  installed=/Applications/Trio.app
  if [[ -d "$installed" ]] && codesign --verify --strict -R="$requirement" "$installed" 2>/dev/null; then
    previous="$(codesign -d -r- "$installed" 2>&1 | sed -n 's/^designated => //p')"
    [[ -n "$previous" ]] && codesign --verify --strict -R="$previous" "$app" || {
      echo '新版签名未通过已安装版本的身份检查。' >&2
      exit 1
    }
  fi
fi
printf "Built %s\n" "$app"
