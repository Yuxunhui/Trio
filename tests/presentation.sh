#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build
node tests/ProbeUI.cjs
xcrun clang -fobjc-arc -fblocks -mmacosx-version-min=13.0 -framework AppKit \
  -framework Foundation -framework WebKit -framework Carbon -framework ApplicationServices \
  -framework ImageIO -framework CoreGraphics tests/PresentationProbe.m -o build/PresentationProbe
build/PresentationProbe
