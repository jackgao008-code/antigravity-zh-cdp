#!/bin/zsh
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
CORE_DIR="$REPO_DIR/core"
APP_NAME="Antigravity 中文版.app"

if [ -w "/Applications" ]; then
  TARGET_DIR="/Applications"
else
  TARGET_DIR="$HOME/Applications"
  mkdir -p "$TARGET_DIR"
fi
TARGET_APP="$TARGET_DIR/$APP_NAME"

SRC_APP=""
if [ -d "/Applications/Antigravity.app" ]; then
  SRC_APP="/Applications/Antigravity.app"
elif [ -d "$HOME/Applications/Antigravity.app" ]; then
  SRC_APP="$HOME/Applications/Antigravity.app"
fi

if [ -z "$SRC_APP" ]; then
  echo "未找到官方 Antigravity.app，请先将其安装到「应用程序」目录后再试。"
  read -r "?请按回车键退出..." 2>/dev/null || true
  exit 1
fi

echo "正在准备「$APP_NAME」启动器..."

TMP_SRC="$(mktemp /tmp/agy_zh_launcher.XXXXXX.applescript)"
trap 'rm -f "$TMP_SRC"' EXIT

cat > "$TMP_SRC" <<'EOF'
set appPath to POSIX path of (path to me)
set launchScript to appPath & "Contents/Resources/zh/scripts/launch-mac-gui.sh"
do shell script "/bin/zsh " & quoted form of launchScript & " --gui >/dev/null 2>&1 &"
EOF

rm -rf "$TARGET_APP"
/usr/bin/osacompile -o "$TARGET_APP" "$TMP_SRC"

RES_ZH="$TARGET_APP/Contents/Resources/zh"
mkdir -p "$RES_ZH/scripts"
cp "$CORE_DIR/overlay.js" "$RES_ZH/overlay.js"
cp "$CORE_DIR/dict.json" "$RES_ZH/dict.json"
cp "$CORE_DIR/cdp-injector.js" "$RES_ZH/cdp-injector.js"
cp "$CORE_DIR/scripts/cdp-injector.pl" "$RES_ZH/scripts/cdp-injector.pl"
cp "$CORE_DIR/scripts/launch-mac-gui.sh" "$RES_ZH/scripts/launch-mac-gui.sh"
chmod +x "$RES_ZH/cdp-injector.js" "$RES_ZH/scripts/cdp-injector.pl" "$RES_ZH/scripts/launch-mac-gui.sh"

if [ -f "$SRC_APP/Contents/Resources/icon.icns" ]; then
  cp "$SRC_APP/Contents/Resources/icon.icns" "$TARGET_APP/Contents/Resources/applet.icns"
fi

PLIST="$TARGET_APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Delete :CFBundleIdentifier" "$PLIST" >/dev/null 2>&1 || true
/usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string com.local.antigravity-zh-launcher" "$PLIST"
/usr/libexec/PlistBuddy -c "Delete :CFBundleName" "$PLIST" >/dev/null 2>&1 || true
/usr/libexec/PlistBuddy -c "Add :CFBundleName string Antigravity 中文版" "$PLIST"
/usr/libexec/PlistBuddy -c "Delete :LSUIElement" "$PLIST" >/dev/null 2>&1 || true
/usr/libexec/PlistBuddy -c "Add :LSUIElement bool true" "$PLIST"

/usr/bin/codesign --force --deep --sign - "$TARGET_APP" >/dev/null 2>&1 || true
touch "$TARGET_APP"

echo "============================================================"
echo "已生成自包含启动器：$TARGET_APP"
echo "以后只需在「应用程序」或程序坞里直接点击「$APP_NAME」即可，"
echo "本下载文件夹以后放着或删掉都不用再管。"
echo "正在为您启动中文版 Antigravity..."
echo "============================================================"

# 立即触发一次启动逻辑（若原版未退出会弹出图形化引导框）
open "$TARGET_APP"
