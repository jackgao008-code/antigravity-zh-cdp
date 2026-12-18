#!/bin/zsh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
CDP_PORT="${AGY_CDP_PORT:-19222}"
GUI_MODE=0
if [ "${1:-}" = "--gui" ]; then
  GUI_MODE=1
fi

PID_FILE="/tmp/antigravity-zh-cdp-${USER:-user}.pid"
LOG_FILE="/tmp/antigravity-zh-cdp-${USER:-user}.log"

find_antigravity_app() {
  if [ -d "/Applications/Antigravity.app" ]; then
    echo "/Applications/Antigravity.app"
  elif [ -d "$HOME/Applications/Antigravity.app" ]; then
    echo "$HOME/Applications/Antigravity.app"
  fi
}

notify_error() {
  local msg="$1"
  if [ "$GUI_MODE" -eq 1 ]; then
    /usr/bin/osascript -e "display alert \"Antigravity 中文启动器\" message \"${msg}\" as warning buttons {\"好\"} default button \"好\"" >/dev/null 2>&1 || true
  else
    echo "$msg"
  fi
}

APP_PATH="$(find_antigravity_app || true)"
if [ -z "$APP_PATH" ]; then
  notify_error "未找到原生 Antigravity.app，请确认已将其安装到「应用程序」目录。"
  exit 1
fi

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1 && [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1091
  source "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 || true
fi

start_injector_bg() {
  if [ -f "$PID_FILE" ]; then
    local old_pid
    old_pid="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [ -n "$old_pid" ] && kill -0 "$old_pid" 2>/dev/null; then
      return 0
    fi
  fi

  if command -v node >/dev/null 2>&1; then
    nohup node "$ROOT_DIR/cdp-injector.js" --port "$CDP_PORT" --wait 30 >"$LOG_FILE" 2>&1 </dev/null &
  else
    nohup /usr/bin/perl "$ROOT_DIR/scripts/cdp-injector.pl" --port "$CDP_PORT" --wait 30 >"$LOG_FILE" 2>&1 </dev/null &
  fi
  echo "$!" > "$PID_FILE"
}

# 若 CDP 端口已就绪：确保注入器在运行并激活窗口
if curl -fsS "http://127.0.0.1:${CDP_PORT}/json/version" >/dev/null 2>&1; then
  start_injector_bg
  open -a "$APP_PATH"
  exit 0
fi

# 若原版正在以无调试端口模式运行，提醒用户先退出，或提供一键安全退出并重启
if pgrep -x "Antigravity" >/dev/null 2>&1; then
  if [ "$GUI_MODE" -eq 1 ]; then
    CHOICE="$(/usr/bin/osascript -e 'button returned of (display dialog "检测到 Antigravity 当前正在以原生英文模式运行。\n\n为避免打断进行中的任务，您可以手动按 Cmd+Q 退出后再重新打开「Antigravity 中文版」，或点击右侧按钮由启动器安全退出并重启。" with title "Antigravity 中文版" buttons {"稍后自己退", "安全退出并重启"} default button "稍后自己退")' 2>/dev/null || echo "稍后自己退")"
    if [ "$CHOICE" != "安全退出并重启" ]; then
      exit 0
    fi
    /usr/bin/osascript -e 'tell application "Antigravity" to quit' >/dev/null 2>&1 || true
    waited=0
    while pgrep -x "Antigravity" >/dev/null 2>&1 && [ "$waited" -lt 16 ]; do
      sleep 0.5
      waited=$((waited + 1))
    done
    if pgrep -x "Antigravity" >/dev/null 2>&1; then
      notify_error "Antigravity 暂未完成退出（可能有正在确认的弹窗），请手动按 Cmd+Q 完全退出后再试。"
      exit 1
    fi
  else
    echo "============================================================"
    echo "检测到 Antigravity 当前正在运行（原生英文模式）。"
    echo "请先切回 Antigravity 并按 Cmd+Q 完全退出后再运行本启动器。"
    echo "============================================================"
    exit 0
  fi
fi

open -a "$APP_PATH" --args "--remote-debugging-port=${CDP_PORT}"
start_injector_bg
