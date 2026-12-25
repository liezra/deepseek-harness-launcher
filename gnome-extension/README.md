# DeepSeek Harness tray extension

GNOME Shell top-bar tray indicator for the DeepSeek Harness Web service.

- UUID: `dsh-web-tray@local`
- Display name: `DeepSeek Harness`
- Install dir: `~/.local/share/gnome-shell/extensions/dsh-web-tray@local/`
- Targets GNOME Shell 45–51 (ESM extension API), validated on GNOME Shell 51.2.

## Behavior

- The indicator is visible only while `$XDG_RUNTIME_DIR/dsh-web/state.json`
  (resolved with `GLib.get_user_runtime_dir()`)
  parses as JSON with a truthy `running`. Missing, unreadable, invalid, or
  `running: false` states hide the indicator. The menu is closed automatically
  if the service stops while it is open.
- Changes are picked up by `Gio.FileMonitor` on the runtime directory (for the
  `dsh-web` directory appearing/disappearing) and on `dsh-web/` itself, with a
  1500 ms polling fallback.
- The menu is a compact dashboard:
  - header: `DeepSeek Harness` plus a `运行中` / `运行中（root）` badge and the
    URL from `state.url` (default `http://127.0.0.1:3080`), wrapped to keep the
    menu narrow;
  - rows: `账户余额`, `Harness 版本`, `当前模型`, `模型版本`, `推理等级`;
  - a `正在执行的任务` section appears only when `dsh-webctl dashboard --json`
    reports running tasks (up to 3 rows, plus an overflow line). Each task row
    is clickable and calls `dsh-webctl open` to wake the Web UI;
  - action items below the dashboard.
- Dashboard data is loaded asynchronously when the menu opens by running
  `dsh-webctl dashboard --json` with `Gio.Subprocess` (stdout captured, no shell);
  cached values are shown immediately while the refresh runs. Values are `…`
  while loading and `—` when unavailable; a failed balance query is shown as
  `获取失败`, never as zero.
- Menu actions, in order (the manager path is resolved from
  `GLib.get_home_dir()` at load time):
  1. `打开 DeepSeek Harness` → `$HOME/.local/bin/dsh-webctl open`
  2. `打开 DSH 终端` → `$HOME/.local/bin/dsh-webctl terminal`
  3. `重启 Web 服务` → `$HOME/.local/bin/dsh-webctl restart`
  4. `以 root 重启 DSH` → `$HOME/.local/bin/dsh-webctl root-restart`
  5. `彻底退出` → `$HOME/.local/bin/dsh-webctl quit`
- Actions are spawned asynchronously with `Gio.Subprocess.new(argv, NONE)` (no
  shell), the menu is closed first, and failures are logged via
  `console.error` only.
- On enable, stale enabled UUIDs from older `dsh-web-tray@*` installations are
  pruned from `org.gnome.shell enabled-extensions`, so upgrading the extension
  (or its UUID) cannot leave duplicate tray icons behind.
- GNOME Shell 51 removed the GObject `spacing` property from `St.BoxLayout`;
  the dashboard sets box spacing through the CSS `spacing` property in
  `stylesheet.css` instead of constructor properties. Passing `spacing` to
  `St.BoxLayout` makes extension enable fail with
  `No property spacing on StBoxLayout`.
- `以 root 重启 DSH` delegates to `dsh-webctl root-restart`, which uses
  `pkexec`/polkit for authentication; the header badge shows `运行中（root）`
  while `state.root` is true.
- The icon is `icons/dsh-web-symbolic.svg` (16px whale adapted from the official
  DSH favicon), loaded with `Gio.icon_new_for_string()` and styled with
  `system-status-icon` so GNOME recolors it for the top bar.

## GNOME 51 installation caveat

GNOME 51's `ExtensionManager` scans extension directories **only at shell
startup**. A newly copied extension UUID is not discovered by the running shell:

- `gnome-extensions info/enable dsh-web-tray@local` reports that the
  extension does not exist until the shell restarts.
- `org.gnome.Shell.Extensions.ReloadExtension` is not implemented (the running
  shell answers `UnknownMethod`); `InstallRemoteExtension` only downloads from
  extensions.gnome.org; `org.gnome.Shell.Eval` is disabled.
- Disabling and re-enabling an extension through D-Bus does not reload its ES
  module or metadata in the running shell either.
- `gnome-extensions install` copies the bundle but does not notify the shell.

Therefore the UUID has been appended to
`org.gnome.shell enabled-extensions`; the extension becomes ACTIVE on the next
login or shell restart. After restarting, verify with:

```sh
gnome-extensions info dsh-web-tray@local   # 状态: ACTIVE
journalctl --user -b _COMM=gnome-shell | grep -i dsh-web-tray
```

Updates to an already loaded extension's JS also take effect only after the
next shell start (extension ES modules are imported once per shell process).

## Files

- `extension.js` – `Extension` class, panel indicator, state monitoring,
  dashboard fetch/rendering and task rows.
- `metadata.json` – UUID, name, description, `shell-version` 45–51.
- `stylesheet.css` – dashboard header, metric rows and task row typography.
- `icons/dsh-web-symbolic.svg` – symbolic 16px whale icon.
