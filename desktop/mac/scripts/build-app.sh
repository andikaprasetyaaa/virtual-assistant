#!/bin/zsh
# Builds Rin.app (Apple silicon, macOS 14+). With --install, copies it to ~/Applications and opens it.
set -euo pipefail
cd "$(dirname "$0")/.."

swift build -c release --arch arm64
BIN="$(swift build -c release --arch arm64 --show-bin-path)/RinDesktop"
APP=build/Rin.app

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/RinDesktop"
cp Support/Info.plist "$APP/Contents/Info.plist"
# Ad-hoc signature: enough for the mic/speech/Accessibility prompts on your own Mac.
codesign --force --sign - --identifier id.rin.desktop "$APP"
echo "Built $APP"

if [[ "${1:-}" == "--install" ]]; then
  pkill -x RinDesktop 2>/dev/null || true
  mkdir -p "$HOME/Applications"
  rm -rf "$HOME/Applications/Rin.app"
  cp -R "$APP" "$HOME/Applications/Rin.app"
  open "$HOME/Applications/Rin.app"
  echo "Installed to ~/Applications/Rin.app"
fi
