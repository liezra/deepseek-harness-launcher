// SPDX-License-Identifier: MIT
//
// DeepSeek Harness top-bar tray indicator for GNOME Shell.
//
// The indicator is shown only while the DSH Web manager reports a running
// service in $XDG_RUNTIME_DIR/dsh-web/state.json.  Menu actions delegate to
// the user-level `dsh-webctl` helper and never block the shell.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

// St.BoxLayout switched from `vertical` to `orientation` in GNOME 48.
const SHELL_MAJOR = Number.parseInt(Config.PACKAGE_VERSION.split('.')[0]);
const VERTICAL_BOX_PROPS = SHELL_MAJOR >= 48
    ? {orientation: Clutter.Orientation.VERTICAL}
    : {vertical: true};

const STATE_DIR_NAME = 'dsh-web';
const STATE_FILE_NAME = 'state.json';
const DEFAULT_URL = 'http://127.0.0.1:3080';
// Resolve the manager from the current user's home so the extension is not
// tied to a particular account or machine.
const CTL_PATH = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'dsh-webctl']);
const POLL_INTERVAL_MS = 1500;
const URL_WRAP_WIDTH = 340;

const STATUS_RUNNING = 'DSH Web · 运行中';
const STATUS_RUNNING_ROOT = 'DSH Web · 运行中（root）';
const STATUS_STOPPED = 'DSH Web · 已停止';

export default class DshWebTrayExtension extends Extension {
    enable() {
        this._running = false;
        this._root = false;
        this._url = DEFAULT_URL;
        this._indicator = null;
        this._indicatorVisible = null;
        this._statusLabel = null;
        this._urlLabel = null;
        this._pollId = 0;
        this._runtimeMonitor = null;
        this._stateDirMonitor = null;

        this._runtimeDir = GLib.get_user_runtime_dir();
        this._stateDir = GLib.build_filenamev([this._runtimeDir, STATE_DIR_NAME]);
        this._runtimeDirFile = Gio.File.new_for_path(this._runtimeDir);
        this._stateDirFile = Gio.File.new_for_path(this._stateDir);
        this._stateFile = Gio.File.new_for_path(
            GLib.build_filenamev([this._stateDir, STATE_FILE_NAME]));

        this._indicator = this._createIndicator();
        // Start hidden; _refresh() decides whether the service is running.
        this._indicator.visible = false;
        Main.panel.addToStatusArea(this.uuid, this._indicator, 0, 'right');

        this._setupMonitors();
        this._refresh();

        this._pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_INTERVAL_MS, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });

        this._pruneStaleTrayUuids();
    }

    _pruneStaleTrayUuids() {
        // Keep only this extension's UUID among DSH tray entries; this cleans
        // up an older UUID after an upgrade without touching other extensions.
        try {
            const settings = new Gio.Settings({schema_id: 'org.gnome.shell'});
            const enabled = settings.get_strv('enabled-extensions');
            const pruned = enabled.filter(uuid =>
                uuid === this.uuid || !uuid.startsWith('dsh-web-tray@'));
            if (pruned.length !== enabled.length)
                settings.set_strv('enabled-extensions', pruned);
        } catch (e) {
            console.error(`dsh-web-tray: could not prune stale tray UUIDs: ${e.message}`);
        }
    }

    disable() {
        if (this._pollId) {
            GLib.source_remove(this._pollId);
            this._pollId = 0;
        }

        if (this._runtimeMonitor) {
            this._runtimeMonitor.cancel();
            this._runtimeMonitor = null;
        }
        this._dropStateDirMonitor();

        this._indicator?.destroy();
        this._indicator = null;
        this._indicatorVisible = null;
        this._statusLabel = null;
        this._urlLabel = null;
    }

    _createIndicator() {
        const indicator = new PanelMenu.Button(0.5, 'DeepSeek Harness');

        const iconPath = GLib.build_filenamev([this.path, 'icons', 'dsh-web-symbolic.svg']);
        const icon = new St.Icon({
            gicon: Gio.icon_new_for_string(iconPath),
            style_class: 'system-status-icon',
        });
        indicator.add_child(icon);

        const statusItem = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            style_class: 'dsh-status-item',
        });
        statusItem.can_focus = false;

        const statusBox = new St.BoxLayout({
            ...VERTICAL_BOX_PROPS,
            x_expand: true,
            style_class: 'dsh-status-box',
        });

        this._statusLabel = new St.Label({
            text: STATUS_STOPPED,
            style_class: 'dsh-status-title',
        });
        this._urlLabel = new St.Label({
            text: DEFAULT_URL,
            style_class: 'dsh-status-url',
        });
        // URLs may carry a long token; wrap instead of widening the menu.
        this._urlLabel.clutter_text.line_wrap = true;
        this._urlLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._urlLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._urlLabel.set_width(URL_WRAP_WIDTH);

        statusBox.add_child(this._statusLabel);
        statusBox.add_child(this._urlLabel);
        statusItem.add_child(statusBox);
        indicator.menu.addMenuItem(statusItem);

        this._addActionItem(indicator, '打开 DeepSeek Harness', 'open');
        this._addActionItem(indicator, '打开 DSH 终端', 'terminal');
        this._addActionItem(indicator, '重启 Web 服务', 'restart');
        this._addActionItem(indicator, '以 root 重启 DSH', 'root-restart');
        indicator.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._addActionItem(indicator, '彻底退出', 'quit');

        return indicator;
    }

    _addActionItem(indicator, label, action) {
        const item = new PopupMenu.PopupMenuItem(label);
        item.connect('activate', () => this._runAction(action));
        indicator.menu.addMenuItem(item);
    }

    _setupMonitors() {
        try {
            this._runtimeMonitor = this._runtimeDirFile.monitor_directory(
                Gio.FileMonitorFlags.WATCH_MOVES, null);
            this._runtimeMonitor.connect('changed', (_monitor, file) => {
                if (file.get_basename() === STATE_DIR_NAME)
                    this._refresh();
            });
        } catch (e) {
            console.error(`dsh-web-tray: unable to watch ${this._runtimeDir}: ${e.message}`);
        }

        this._syncStateDirMonitor();
    }

    _syncStateDirMonitor() {
        if (!GLib.file_test(this._stateDir, GLib.FileTest.IS_DIR)) {
            this._dropStateDirMonitor();
            return;
        }

        if (this._stateDirMonitor)
            return;

        try {
            this._stateDirMonitor = this._stateDirFile.monitor_directory(
                Gio.FileMonitorFlags.WATCH_MOVES, null);
            this._stateDirMonitor.connect('changed', () => this._refresh());
        } catch (e) {
            this._stateDirMonitor = null;
            console.error(`dsh-web-tray: unable to watch ${this._stateDir}: ${e.message}`);
        }
    }

    _dropStateDirMonitor() {
        if (this._stateDirMonitor) {
            this._stateDirMonitor.cancel();
            this._stateDirMonitor = null;
        }
    }

    _refresh() {
        if (!this._indicator)
            return;

        this._syncStateDirMonitor();

        const {running, url, root} = this._readState();
        this._applyState(running, url, root);
    }

    _readState() {
        let running = false;
        let root = false;
        let url = DEFAULT_URL;

        try {
            const [ok, contents] = this._stateFile.load_contents(null);
            if (ok && contents?.length) {
                const state = JSON.parse(new TextDecoder().decode(contents));
                if (state && typeof state === 'object' && state.running) {
                    running = true;
                    root = !!state.root;
                    if (typeof state.url === 'string' && state.url.trim())
                        url = state.url.trim();
                }
            }
        } catch {
            // Missing, unreadable, or partially written state: not running.
        }

        return {running, url, root};
    }

    _applyState(running, url, root) {
        this._running = running;
        this._root = !!root;
        this._url = url;

        let status = STATUS_STOPPED;
        if (running)
            status = this._root ? STATUS_RUNNING_ROOT : STATUS_RUNNING;
        if (this._statusLabel.text !== status)
            this._statusLabel.text = status;
        if (this._urlLabel.text !== url)
            this._urlLabel.text = url;

        this._setVisible(running);
    }

    _setVisible(visible) {
        if (!this._indicator || this._indicatorVisible === visible)
            return;

        this._indicatorVisible = visible;

        if (!visible)
            this._indicator.menu.close();

        // PanelMenu.Button is wrapped in a St.Bin container that is what the
        // panel actually allocates; hide both so no empty gap remains.
        this._indicator.visible = visible;
        this._indicator.container.visible = visible;
    }

    _runAction(action) {
        this._indicator?.menu.close();

        try {
            const proc = Gio.Subprocess.new(
                [CTL_PATH, action], Gio.SubprocessFlags.NONE);
            proc.wait_check_async(null, (subprocess, result) => {
                try {
                    subprocess.wait_check_finish(result);
                } catch (e) {
                    console.error(`dsh-web-tray: dsh-webctl ${action} failed: ${e.message}`);
                }
            });
        } catch (e) {
            console.error(`dsh-web-tray: failed to run dsh-webctl ${action}: ${e.message}`);
        }
    }
}
