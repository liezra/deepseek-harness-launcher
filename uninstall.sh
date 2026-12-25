#!/usr/bin/env bash
#
# Uninstall the DeepSeek Harness desktop launcher, top-bar tray extension,
# notification fallback and background service for the current user.
#
set -euo pipefail

HOME="${HOME:?HOME is not set}"

BIN_DIR="$HOME/.local/bin"
APP_DIR="$HOME/.local/share/dsh-web"
ICON_ROOT="$HOME/.local/share/icons/hicolor"
APP_DESKTOP_DIR="$HOME/.local/share/applications"
APP_DESKTOP="$APP_DESKTOP_DIR/dsh-web.desktop"
CONFIG_DIR="$HOME/.config/dsh-web"
RUNTIME_BASE="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
STATE_DIR="$RUNTIME_BASE/dsh-web"
LOG_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/dsh-web"

ASSUME_YES=0
for arg in "$@"; do
    case "$arg" in
        -y|--yes)
            ASSUME_YES=1
            ;;
        -h|--help)
            cat <<'EOF'
用法：bash uninstall.sh [--yes]

卸载当前用户的 DeepSeek Harness 桌面启动器、托盘扩展、后台服务与相关文件。
  -y, --yes    不再询问确认（适合脚本调用）
EOF
            exit 0
            ;;
        *)
            printf '未知参数：%s\n' "$arg" >&2
            exit 2
            ;;
    esac
done

say() {
    printf '[dsh-uninstall] %s\n' "$*"
}

warn() {
    printf '[dsh-uninstall] 提示：%s\n' "$*" >&2
}

if [ "$ASSUME_YES" != "1" ]; then
    if [ -t 0 ]; then
        printf '将停止 DeepSeek Harness 后台服务，并删除启动器、托盘扩展、桌面入口、图标、配置与日志。继续？[y/N] '
        read -r answer || answer=""
        case "${answer:-}" in
            y|Y|yes|YES) ;;
            *)
                say "已取消。"
                exit 0
                ;;
        esac
    else
        printf '非交互模式下请使用 --yes（或 -y）。\n' >&2
        exit 1
    fi
fi

safe_rm_rf() {
    local target="${1:-}"
    case "$target" in
        ""|"/"|"$HOME"|"$HOME/")
            printf '拒绝删除异常路径：%s\n' "$target" >&2
            exit 1
            ;;
    esac
    rm -rf -- "$target"
}

# 1. Stop the managed service, a DSH Web on its configured port, and the
#    notification-area helper.
if [ -x "$BIN_DIR/dsh-webctl" ]; then
    say "停止 DeepSeek Harness 后台服务与后台终端"
    if ! "$BIN_DIR/dsh-webctl" quit >/dev/null 2>&1; then
        warn "dsh-webctl quit 未完全成功，继续清理启动器文件"
    fi
else
    say "未找到 $BIN_DIR/dsh-webctl，跳过服务停止"
fi

# If a root-mode launch survived (manager missing or authorization cancelled),
# try once more to stop it as root.  root-launch.json is removed on success.
if [ -f "$STATE_DIR/root-launch.json" ]; then
    PYTHON="$(command -v python3 || true)"
    if command -v pkexec >/dev/null 2>&1 && [ -n "$PYTHON" ] && [ -x "$BIN_DIR/dsh-webctl" ]; then
        say "检测到 root 模式服务，请求管理员授权停止"
        if ! pkexec "$PYTHON" "$BIN_DIR/dsh-webctl" _root-stop \
            --launch "$STATE_DIR/root-launch.json" >/dev/null 2>&1; then
            warn "root 模式 DSH 未能完全停止；请检查 root 用户的 dsh/tmux 进程"
        fi
    else
        warn "检测到 root 模式启动信息，但无法调用 pkexec 完成清理"
    fi
fi

# The launcher uses a private tmux socket; never touch the user's own sessions.
if command -v tmux >/dev/null 2>&1; then
    tmux -L dsh-web kill-session -t dsh-web >/dev/null 2>&1 || true
fi

# Best-effort cleanup if the manager was already missing while the helper lived.
if [ -f "$STATE_DIR/notifier.pid" ]; then
    notifier_pid="$(cat "$STATE_DIR/notifier.pid" 2>/dev/null || true)"
    case "$notifier_pid" in
        ''|*[!0-9]*) ;;
        *)
            if [ -r "/proc/$notifier_pid/cmdline" ] &&
                tr '\0' ' ' < "/proc/$notifier_pid/cmdline" 2>/dev/null |
                    grep -q 'dsh-webctl.*_notify'; then
                kill "$notifier_pid" 2>/dev/null || true
            fi
            ;;
    esac
fi

# 2. Remove every DSH tray UUID (current and legacy), extension directory and
#    the Dock favorite.
say "清理 GNOME 托盘扩展、旧 UUID 与 Dock 固定项"
python3 - "$HOME" <<'PY'
import ast
import shutil
import subprocess
import sys
from pathlib import Path

home = Path(sys.argv[1])
prefix = "dsh-web-tray@"


def shell_setting(key: str):
    try:
        raw = subprocess.check_output(
            ["gsettings", "get", "org.gnome.shell", key], text=True
        ).strip()
        return list(ast.literal_eval(raw)) if raw else []
    except Exception:
        return []


if shutil.which("gsettings"):
    for key in ("enabled-extensions", "disabled-extensions"):
        items = shell_setting(key)
        kept = [value for value in items if not value.startswith(prefix)]
        if kept != items:
            subprocess.run(
                ["gsettings", "set", "org.gnome.shell", key, repr(kept)],
                check=False,
            )

    favorites = shell_setting("favorite-apps")
    kept = [value for value in favorites if value != "dsh-web.desktop"]
    if kept != favorites:
        subprocess.run(
            ["gsettings", "set", "org.gnome.shell", "favorite-apps", repr(kept)],
            check=False,
        )

extensions_dir = home / ".local/share/gnome-shell/extensions"
if extensions_dir.is_dir():
    for entry in extensions_dir.iterdir():
        if not entry.name.startswith(prefix):
            continue
        try:
            if entry.is_symlink() or entry.is_file():
                entry.unlink()
            else:
                shutil.rmtree(entry)
        except OSError as exc:
            print(f"[dsh-uninstall] 提示：无法删除 {entry}: {exc}", file=sys.stderr)
PY

# 3. Remove desktop entries, icons, config, logs, runtime state and the
#    installed program directory.
say "删除程序、桌面入口、图标、配置、日志与运行时状态"
DESKTOP_DIRS=()
if command -v xdg-user-dir >/dev/null 2>&1; then
    DESKTOP_DIR="$(xdg-user-dir DESKTOP 2>/dev/null || true)"
    if [ -n "$DESKTOP_DIR" ]; then
        DESKTOP_DIRS+=("$DESKTOP_DIR")
    fi
fi
DESKTOP_DIRS+=("$HOME/Desktop" "$HOME/桌面")

rm -f -- \
    "$BIN_DIR/dsh-webctl" \
    "$APP_DESKTOP" \
    "$ICON_ROOT/512x512/apps/dsh-web.png" \
    "$ICON_ROOT/192x192/apps/dsh-web.png"
for dir in "${DESKTOP_DIRS[@]}"; do
    rm -f -- "$dir/DeepSeek Harness.desktop"
done

if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$APP_DESKTOP_DIR" >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -f -t "$ICON_ROOT" >/dev/null 2>&1 || true
fi

if [ -e "$APP_DIR" ]; then
    safe_rm_rf "$APP_DIR"
fi
if [ -e "$CONFIG_DIR" ]; then
    safe_rm_rf "$CONFIG_DIR"
fi
if [ -e "$LOG_DIR" ]; then
    safe_rm_rf "$LOG_DIR"
fi
if [ -e "$STATE_DIR" ]; then
    safe_rm_rf "$STATE_DIR"
fi

say "卸载完成。"
say "DeepSeek Harness 的后台服务、托盘扩展、桌面入口与配置已移除。"
say "如果当前 GNOME 会话仍显示旧托盘图标，注销并重新登录一次即可。"
