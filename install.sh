#!/usr/bin/env bash
#
# Install the DeepSeek Harness desktop launcher, top-bar tray extension and
# notification-area fallback for the current user.  No root privileges are
# needed or requested.
#
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
HOME="${HOME:?HOME is not set}"

BIN_DIR="$HOME/.local/bin"
APP_DIR="$HOME/.local/share/dsh-web"
ICON_ROOT="$HOME/.local/share/icons/hicolor"
APP_DESKTOP_DIR="$HOME/.local/share/applications"
APP_DESKTOP="$APP_DESKTOP_DIR/dsh-web.desktop"
CONFIG_DIR="$HOME/.config/dsh-web"
CONFIG_FILE="$CONFIG_DIR/config.json"
EXT_UUID="dsh-web-tray@local"
EXT_DEST="$HOME/.local/share/gnome-shell/extensions/$EXT_UUID"

say() {
    printf '[dsh-launcher] %s\n' "$*"
}

die() {
    printf '[dsh-launcher] 错误：%s\n' "$*" >&2
    exit 1
}

[ -f "$SCRIPT_DIR/bin/dsh-webctl" ] || die "缺少 $SCRIPT_DIR/bin/dsh-webctl"
[ -f "$SCRIPT_DIR/share/applications/dsh-web.desktop.in" ] || die "缺少 desktop 模板"
[ -f "$SCRIPT_DIR/share/icons/hicolor/512x512/apps/dsh-web.png" ] || die "缺少应用图标"

say "安装后台服务管理器到 $BIN_DIR"
install -d -m 755 "$BIN_DIR"
install -m 755 "$SCRIPT_DIR/bin/dsh-webctl" "$BIN_DIR/dsh-webctl"

say "安装应用图标"
install -d -m 755 "$ICON_ROOT/512x512/apps" "$ICON_ROOT/192x192/apps"
install -m 644 "$SCRIPT_DIR/share/icons/hicolor/512x512/apps/dsh-web.png" \
    "$ICON_ROOT/512x512/apps/dsh-web.png"
install -m 644 "$SCRIPT_DIR/share/icons/hicolor/192x192/apps/dsh-web.png" \
    "$ICON_ROOT/192x192/apps/dsh-web.png"
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -f -t "$ICON_ROOT" >/dev/null 2>&1 || true
fi

say "写入默认配置（已有配置不会被覆盖）"
install -d -m 755 "$CONFIG_DIR"
python3 - "$CONFIG_FILE" "$HOME" <<'PY'
import json
import os
import sys

path, home = sys.argv[1], sys.argv[2]
if os.path.exists(path):
    raise SystemExit(0)
data = {"port": 3080, "host": "127.0.0.1", "workdir": home}
with open(path, "w", encoding="utf-8") as handle:
    json.dump(data, handle, ensure_ascii=False, indent=2)
    handle.write("\n")
PY
chmod 644 "$CONFIG_FILE"

say "安装桌面入口与桌面图标"
install -d -m 755 "$APP_DESKTOP_DIR"
sed "s|@HOME@|$HOME|g" "$SCRIPT_DIR/share/applications/dsh-web.desktop.in" > "$APP_DESKTOP"
chmod 644 "$APP_DESKTOP"
if command -v desktop-file-validate >/dev/null 2>&1; then
    if ! desktop-file-validate "$APP_DESKTOP"; then
        say "警告：desktop-file-validate 报告了样式问题（入口仍会安装）"
    fi
fi
if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$APP_DESKTOP_DIR" >/dev/null 2>&1 || true
fi

DESKTOP_DIR="$(xdg-user-dir DESKTOP 2>/dev/null || true)"
if [ -n "$DESKTOP_DIR" ] && [ "$DESKTOP_DIR" != "/" ] && [ "$DESKTOP_DIR" != "$HOME" ]; then
    install -d -m 755 "$DESKTOP_DIR"
    DESKTOP_COPY="$DESKTOP_DIR/DeepSeek Harness.desktop"
    cp "$APP_DESKTOP" "$DESKTOP_COPY"
    chmod 755 "$DESKTOP_COPY"
    if command -v gio >/dev/null 2>&1; then
        gio set "$DESKTOP_COPY" metadata::trusted true >/dev/null 2>&1 || true
    fi
    say "桌面副本：$DESKTOP_COPY（GNOME 桌面图标未启用时请用 Dock / 应用列表）"
fi

if [ -d "$SCRIPT_DIR/gnome-extension" ] && [ -f "$SCRIPT_DIR/gnome-extension/metadata.json" ]; then
    say "安装 GNOME 顶栏托盘扩展（$EXT_UUID）"
    EXT_PREVIOUSLY_INSTALLED=0
    EXT_WAS_ENABLED=0
    if [ -d "$EXT_DEST" ]; then
        EXT_PREVIOUSLY_INSTALLED=1
    fi
    if command -v gnome-extensions >/dev/null 2>&1; then
        if gnome-extensions list 2>/dev/null | grep -qx "$EXT_UUID"; then
            EXT_PREVIOUSLY_INSTALLED=1
        fi
        if gnome-extensions list --enabled 2>/dev/null | grep -qx "$EXT_UUID"; then
            EXT_WAS_ENABLED=1
        fi
    fi
    case "$EXT_DEST" in
        "$HOME/.local/share/gnome-shell/extensions/"*) ;;
        *) die "拒绝写入异常扩展路径：$EXT_DEST" ;;
    esac
    if command -v gnome-extensions >/dev/null 2>&1; then
        if gnome-extensions list 2>/dev/null | grep -qx "$EXT_UUID"; then
            gnome-extensions disable "$EXT_UUID" >/dev/null 2>&1 || true
        fi
    fi
    rm -rf -- "$EXT_DEST"
    install -d -m 755 "$(dirname "$EXT_DEST")"
    cp -a "$SCRIPT_DIR/gnome-extension" "$EXT_DEST"
    chmod -R u+rwX,go+rX "$EXT_DEST"
    if command -v gsettings >/dev/null 2>&1; then
        EXT_LIST="$(python3 - "$EXT_UUID" <<'PY'
import ast
import subprocess
import sys

uuid = sys.argv[1]
try:
    raw = subprocess.check_output(
        ["gsettings", "get", "org.gnome.shell", "enabled-extensions"],
        text=True,
    ).strip()
    items = list(ast.literal_eval(raw)) if raw else []
except Exception:
    items = []
# Drop stale DSH tray UUIDs from older installations; only the current UUID wins.
items = [item for item in items if item == uuid or not item.startswith("dsh-web-tray@")]
if uuid not in items:
    items.append(uuid)
print(repr(items))
PY
)"
        gsettings set org.gnome.shell enabled-extensions "$EXT_LIST" >/dev/null 2>&1 || true
    fi
    if command -v gnome-extensions >/dev/null 2>&1; then
        gnome-extensions enable "$EXT_UUID" >/dev/null 2>&1 || true
    fi
    if [ "$EXT_PREVIOUSLY_INSTALLED" = "1" ] && [ "$EXT_WAS_ENABLED" = "1" ]; then
        say "托盘扩展文件已更新。"
        say "GNOME Shell 只在登录时加载扩展代码：请注销并重新登录一次，新的仪表盘菜单才会生效。"
        say "当前会话仍由旧版托盘/通知栏控制；后台服务不受影响。"
    elif command -v gnome-extensions >/dev/null 2>&1 &&
        gnome-extensions list --enabled 2>/dev/null | grep -qx "$EXT_UUID"; then
        say "托盘扩展已在本会话激活。"
    else
        say "托盘扩展已安装并设为本登录自动启用。"
        say "GNOME 51 只在会话启动时发现新扩展：注销并重新登录后，右上角会出现鲸鱼图标。"
        say "当前会话由“通知栏里的彻底退出按钮”接管，无需重登即可使用。"
    fi
fi

if [ "${DSH_NO_PIN:-0}" != "1" ] && command -v gsettings >/dev/null 2>&1; then
    say "将 DeepSeek Harness 固定到 Dock / 应用启动栏"
    FAVORITES="$(python3 - <<'PY'
import ast
import subprocess

app_id = "dsh-web.desktop"
try:
    raw = subprocess.check_output(
        ["gsettings", "get", "org.gnome.shell", "favorite-apps"],
        text=True,
    ).strip()
    items = list(ast.literal_eval(raw)) if raw else []
except Exception:
    items = []
if app_id not in items:
    items.append(app_id)
print(repr(items))
PY
)"
    gsettings set org.gnome.shell favorite-apps "$FAVORITES" >/dev/null 2>&1 || true
fi

if [ -f "$SCRIPT_DIR/README.md" ]; then
    install -d -m 755 "$APP_DIR"
    install -m 644 "$SCRIPT_DIR/README.md" "$APP_DIR/README.md"
fi
if [ -f "$SCRIPT_DIR/LICENSE" ]; then
    install -d -m 755 "$APP_DIR"
    install -m 644 "$SCRIPT_DIR/LICENSE" "$APP_DIR/LICENSE"
fi
if [ -f "$SCRIPT_DIR/uninstall.sh" ]; then
    install -d -m 755 "$APP_DIR"
    install -m 755 "$SCRIPT_DIR/uninstall.sh" "$APP_DIR/uninstall.sh"
fi

say "安装完成。"
say "启动 / 唤醒：点击 Dock 或应用列表中的 DeepSeek Harness，或运行：$BIN_DIR/dsh-webctl open"
say "查看状态：$BIN_DIR/dsh-webctl status"
say "彻底退出：通知栏里的“彻底退出”按钮（登录后改用右上角托盘菜单）"
