#!/bin/bash
# Opt-in for the current Mac user. launchd runs open once per GUI login.
set -euo pipefail
label=local.trio.desktop.login
domain="gui/$(id -u)"
file="$HOME/Library/LaunchAgents/$label.plist"
case "${1:-status}" in
  enable)
    app="${2:-/Applications/Trio.app}"
    [[ "$app" = /* && -x "$app/Contents/MacOS/Trio" ]] || {
      echo "请提供安装后的 Trio.app 绝对路径。" >&2; exit 1;
    }
    [[ "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" = local.trio.desktop ]]
    codesign --verify --strict "$app"
    mkdir -p "$(dirname "$file")"
    tmp="$(mktemp "$file.XXXXXX")"
    trap 'rm -f "$tmp"' EXIT
    plutil -create xml1 "$tmp"
    plutil -insert Label -string "$label" "$tmp"
    plutil -insert LimitLoadToSessionType -string Aqua "$tmp"
    plutil -insert RunAtLoad -bool YES "$tmp"
    plutil -insert ProgramArguments -json '["/usr/bin/open","-g","-j","--args","--background"]' "$tmp"
    plutil -insert ProgramArguments.3 -string "$app" "$tmp"
    plutil -lint "$tmp"
    if [[ -f "$file" ]] && ! cmp -s "$file" "$tmp"; then
      echo "已有其他启动配置。请核对后先执行 bash login.sh disable。" >&2
      exit 1
    fi
    if [[ ! -f "$file" ]]; then mv "$tmp" "$file"; fi
    if ! launchctl print "$domain/$label" >/dev/null 2>&1; then
      launchctl bootstrap "$domain" "$file"
    fi
    ;;
  disable)
    if launchctl print "$domain/$label" >/dev/null 2>&1; then
      launchctl bootout "$domain/$label"
    fi
    if [[ -f "$file" && "$(plutil -extract Label raw "$file")" = "$label" ]]; then
      rm "$file"
    fi
    echo "已取消 Trio 登录启动。"
    exit 0
    ;;
  status) ;;
  *) echo 'bash login.sh enable /Applications/Trio.app | disable | status' >&2; exit 2 ;;
esac
if [[ -f "$file" ]] && launchctl print "$domain/$label" >/dev/null 2>&1; then
  echo "Trio 登录启动已加载。"
  plutil -extract ProgramArguments.3 raw "$file"
else
  echo "未加载 Trio 登录启动项。"
  exit 1
fi
