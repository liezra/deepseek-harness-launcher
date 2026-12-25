// SPDX-License-Identifier: MIT
//
// DeepSeek Harness top-bar tray indicator for GNOME Shell.
//
// The indicator is shown only while the DSH Web manager reports a running
// service in $XDG_RUNTIME_DIR/dsh-web/state.json.  Its menu is a compact
// dashboard (balance, Harness version, current model/version/reasoning effort
// and running tasks) backed by `dsh-webctl dashboard --json`; actions delegate
// to the user-level `dsh-webctl` helper and never block the shell.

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
const MENU_WIDTH = 360;
const METRIC_LABEL_WIDTH = 108;
const METRIC_VALUE_WIDTH = MENU_WIDTH - METRIC_LABEL_WIDTH - 12;
const TASK_TITLE_WIDTH = 280;
const MAX_TASKS = 3;
const FALLBACK_TASK_TITLE = '未命名任务';

const BRAND_NAME = 'DeepSeek Harness';
const STATUS_RUNNING = '运行中';
const STATUS_RUNNING_ROOT = '运行中（root）';
const STATUS_STOPPED = '已停止';

const METRIC_DEFINITIONS = [
    {key: 'balance', label: '账户余额'},
    {key: 'harness', label: 'Harness 版本'},
    {key: 'model', label: '当前模型'},
    {key: 'modelVersion', label: '模型版本'},
    {key: 'reasoning', label: '推理等级'},
];

export default class DshWebTrayExtension extends Extension {
    enable() {
        this._running = false;
        this._root = false;
        this._url = DEFAULT_URL;
        this._indicator = null;
        this._indicatorVisible = null;
        this._statusLabel = null;
        this._stateBadge = null;
        this._urlLabel = null;

        this._metricValues = new Map();
        this._taskSeparator = null;
        this._taskHeading = null;
        this._taskHeadingLabel = null;
        this._taskItems = [];
        this._taskOverflow = null;
        this._taskOverflowLabel = null;

        this._dashboard = null;
        this._dashboardUnavailable = false;
        this._dashboardLoading = false;
        this._dashboardRequest = 0;

        this._pollId = 0;
        this._menuOpenChangedId = 0;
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

        this._menuOpenChangedId = this._indicator.menu.connect(
            'open-state-changed', (_menu, open) => {
                if (open)
                    this._onMenuOpened();
            });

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
        this._dashboardRequest++;
        if (this._menuOpenChangedId && this._indicator?.menu) {
            this._indicator.menu.disconnect(this._menuOpenChangedId);
            this._menuOpenChangedId = 0;
        }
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
        this._stateBadge = null;
        this._urlLabel = null;
        this._metricValues.clear();
        this._taskSeparator = null;
        this._taskHeading = null;
        this._taskHeadingLabel = null;
        this._taskItems = [];
        this._taskOverflow = null;
        this._taskOverflowLabel = null;
        this._dashboard = null;
        this._dashboardLoading = false;
    }

    _createIndicator() {
        const indicator = new PanelMenu.Button(0.5, BRAND_NAME);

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
            spacing: 4,
            style_class: 'dsh-status-box',
        });
        statusBox.set_width(MENU_WIDTH);

        const headerRow = new St.BoxLayout({
            x_expand: true,
            spacing: 8,
            style_class: 'dsh-header-row',
        });
        this._statusLabel = new St.Label({
            text: BRAND_NAME,
            style_class: 'dsh-status-title',
            x_expand: true,
        });
        this._stateBadge = new St.Label({
            text: STATUS_STOPPED,
            style_class: 'dsh-state-badge',
            y_align: Clutter.ActorAlign.CENTER,
        });
        headerRow.add_child(this._statusLabel);
        headerRow.add_child(this._stateBadge);
        statusBox.add_child(headerRow);

        this._urlLabel = new St.Label({
            text: DEFAULT_URL,
            style_class: 'dsh-status-url',
        });
        // URLs may carry a long token; wrap instead of widening the menu.
        this._urlLabel.clutter_text.line_wrap = true;
        this._urlLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._urlLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._urlLabel.set_width(URL_WRAP_WIDTH);
        statusBox.add_child(this._urlLabel);

        const metricsBox = new St.BoxLayout({
            ...VERTICAL_BOX_PROPS,
            x_expand: true,
            spacing: 6,
            style_class: 'dsh-metrics',
        });
        for (const metric of METRIC_DEFINITIONS) {
            const row = new St.BoxLayout({
                x_expand: true,
                spacing: 12,
                style_class: 'dsh-metric-row',
            });
            const label = new St.Label({
                text: metric.label,
                style_class: 'dsh-metric-label',
                y_align: Clutter.ActorAlign.CENTER,
            });
            label.set_width(METRIC_LABEL_WIDTH);
            const value = new St.Label({
                text: '—',
                style_class: 'dsh-metric-value',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            value.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            value.clutter_text.line_wrap = false;
            value.set_width(METRIC_VALUE_WIDTH);
            row.add_child(label);
            row.add_child(value);
            metricsBox.add_child(row);
            this._metricValues.set(metric.key, value);
        }
        statusBox.add_child(metricsBox);
        statusItem.add_child(statusBox);
        indicator.menu.addMenuItem(statusItem);

        // Running-task section: shown only while the dashboard reports tasks.
        this._taskSeparator = new PopupMenu.PopupSeparatorMenuItem();
        this._taskSeparator.visible = false;
        indicator.menu.addMenuItem(this._taskSeparator);

        this._taskHeading = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            style_class: 'dsh-task-heading-item',
        });
        this._taskHeading.can_focus = false;
        this._taskHeadingLabel = new St.Label({
            text: '正在执行的任务',
            style_class: 'dsh-task-heading',
        });
        this._taskHeading.add_child(this._taskHeadingLabel);
        this._taskHeading.visible = false;
        indicator.menu.addMenuItem(this._taskHeading);

        for (let i = 0; i < MAX_TASKS; i++) {
            const item = this._createTaskItem();
            item.visible = false;
            indicator.menu.addMenuItem(item);
            this._taskItems.push(item);
        }

        this._taskOverflow = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            style_class: 'dsh-overflow-item',
        });
        this._taskOverflow.can_focus = false;
        this._taskOverflowLabel = new St.Label({
            text: '',
            style_class: 'dsh-overflow-label',
        });
        this._taskOverflow.add_child(this._taskOverflowLabel);
        this._taskOverflow.visible = false;
        indicator.menu.addMenuItem(this._taskOverflow);

        indicator.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._addActionItem(indicator, '打开 DeepSeek Harness', 'open');
        this._addActionItem(indicator, '打开 DSH 终端', 'terminal');
        this._addActionItem(indicator, '重启 Web 服务', 'restart');
        this._addActionItem(indicator, '以 root 重启 DSH', 'root-restart');
        indicator.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._addActionItem(indicator, '彻底退出', 'quit');

        return indicator;
    }

    _createTaskItem() {
        const item = new PopupMenu.PopupBaseMenuItem({
            style_class: 'popup-menu-item dsh-task-item',
        });
        item.can_focus = true;

        const box = new St.BoxLayout({
            x_expand: true,
            spacing: 10,
            style_class: 'dsh-task-box',
        });
        const icon = new St.Label({
            text: '▶',
            style_class: 'dsh-task-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const textBox = new St.BoxLayout({
            ...VERTICAL_BOX_PROPS,
            x_expand: true,
            spacing: 1,
            style_class: 'dsh-task-text',
        });
        const titleLabel = new St.Label({
            text: '',
            style_class: 'dsh-task-title',
            x_expand: true,
        });
        titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        titleLabel.clutter_text.line_wrap = false;
        titleLabel.set_width(TASK_TITLE_WIDTH);
        const hintLabel = new St.Label({
            text: '点击唤起 DeepSeek Harness Web',
            style_class: 'dsh-task-hint',
        });
        textBox.add_child(titleLabel);
        textBox.add_child(hintLabel);
        const chevron = new St.Label({
            text: '›',
            style_class: 'dsh-task-chevron',
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(icon);
        box.add_child(textBox);
        box.add_child(chevron);
        item.add_child(box);

        item._titleLabel = titleLabel;
        item.connect('activate', () => this._runAction('open'));
        return item;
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
        const previousRunning = this._running;
        const previousRoot = this._root;
        const previousUrl = this._url;

        this._running = running;
        this._root = !!root;
        this._url = url;

        let badge = STATUS_STOPPED;
        if (running)
            badge = this._root ? STATUS_RUNNING_ROOT : STATUS_RUNNING;
        if (this._stateBadge && this._stateBadge.text !== badge)
            this._stateBadge.text = badge;
        if (this._statusLabel && this._statusLabel.text !== BRAND_NAME)
            this._statusLabel.text = BRAND_NAME;
        if (this._urlLabel && this._urlLabel.text !== url)
            this._urlLabel.text = url;

        const stateChanged = previousRunning !== running
            || previousRoot !== this._root
            || previousUrl !== url;
        if (!running || stateChanged)
            this._invalidateDashboard();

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

    _onMenuOpened() {
        if (!this._running || !this._indicator)
            return;
        if (!this._dashboard && !this._dashboardUnavailable)
            this._setMetricsLoading();
        this._fetchDashboard();
    }

    _invalidateDashboard() {
        this._dashboard = null;
        this._dashboardUnavailable = false;
        this._dashboardLoading = false;
        this._dashboardRequest++;
        this._setMetricsUnavailable();
        this._applyTasks([]);
    }

    _setMetric(key, text) {
        const label = this._metricValues.get(key);
        if (label && label.text !== text)
            label.text = text;
    }

    _setMetricsLoading() {
        for (const metric of METRIC_DEFINITIONS)
            this._setMetric(metric.key, '…');
    }

    _setMetricsUnavailable() {
        for (const metric of METRIC_DEFINITIONS)
            this._setMetric(metric.key, '—');
    }

    _fetchDashboard() {
        if (!this._indicator || this._dashboardLoading)
            return;
        const request = ++this._dashboardRequest;
        this._dashboardLoading = true;

        try {
            const proc = Gio.Subprocess.new(
                [CTL_PATH, 'dashboard', '--json'],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            proc.communicate_utf8_async(null, null, (subprocess, result) => {
                this._finishDashboardFetch(request, subprocess, result);
            });
        } catch (e) {
            this._dashboardLoading = false;
            console.error(`dsh-web-tray: could not start dashboard reader: ${e.message}`);
            this._onDashboardFailure(request);
        }
    }

    _finishDashboardFetch(request, subprocess, result) {
        if (request !== this._dashboardRequest || !this._indicator)
            return;

        this._dashboardLoading = false;
        try {
            const [, stdout, stderr] = subprocess.communicate_utf8_finish(result);
            const exited = subprocess.get_if_exited();
            const status = exited ? subprocess.get_exit_status() : null;
            if (!exited || status !== 0) {
                const detail = (stderr || '').trim().slice(0, 200);
                throw new Error(detail || `dashboard exited with status ${status}`);
            }
            const data = JSON.parse(stdout);
            if (!data || typeof data !== 'object' || Array.isArray(data))
                throw new Error('unexpected dashboard payload');
            this._dashboard = data;
            this._dashboardUnavailable = false;
            this._applyDashboard();
        } catch (e) {
            console.error(`dsh-web-tray: dashboard refresh failed: ${e.message}`);
            this._onDashboardFailure(request);
        }
    }

    _onDashboardFailure(request) {
        if (request !== this._dashboardRequest || !this._indicator)
            return;
        this._dashboardUnavailable = true;
        if (!this._dashboard) {
            this._setMetricsUnavailable();
            this._applyTasks([]);
        }
    }

    _applyDashboard() {
        const data = this._dashboard;
        if (!data || typeof data !== 'object') {
            this._setMetricsUnavailable();
            this._applyTasks([]);
            return;
        }

        const balance = data.balance && typeof data.balance === 'object'
            ? data.balance : null;
        let balanceText = '—';
        if (balance) {
            if (balance.status === 'ready' && typeof balance.display === 'string' && balance.display.trim())
                balanceText = balance.display.trim();
            else if (balance.status === 'signed-out')
                balanceText = '未登录';
            else if (balance.status === 'failed')
                balanceText = '获取失败';
        }

        const harness = typeof data.harness_version === 'string' && data.harness_version.trim()
            ? data.harness_version.trim() : '—';

        const model = data.model && typeof data.model === 'object' ? data.model : null;
        let modelName = '—';
        let modelVersion = '—';
        let reasoning = '—';
        if (model) {
            if (typeof model.name === 'string' && model.name.trim())
                modelName = model.name.trim();
            else if (typeof model.id === 'string' && model.id.trim())
                modelName = model.id.trim();
            if (typeof model.version === 'string' && model.version.trim())
                modelVersion = model.version.trim();
            if (typeof model.reasoning_effort_name === 'string' && model.reasoning_effort_name.trim())
                reasoning = model.reasoning_effort_name.trim();
            else if (typeof model.reasoning_effort === 'string' && model.reasoning_effort.trim())
                reasoning = model.reasoning_effort.trim();
        }

        this._setMetric('balance', balanceText);
        this._setMetric('harness', harness);
        this._setMetric('model', modelName);
        this._setMetric('modelVersion', modelVersion);
        this._setMetric('reasoning', reasoning);

        this._applyTasks(Array.isArray(data.tasks) ? data.tasks : []);
    }

    _applyTasks(tasks) {
        if (!this._taskSeparator || !this._taskHeading)
            return;

        const titles = tasks
            .map(task => {
                if (!task || typeof task !== 'object')
                    return FALLBACK_TASK_TITLE;
                const title = typeof task.title === 'string' ? task.title : '';
                const normalized = title.replace(/\s+/g, ' ').trim();
                return normalized || FALLBACK_TASK_TITLE;
            })
            .filter(title => title.length > 0);

        const visibleCount = Math.min(titles.length, MAX_TASKS);
        const show = titles.length > 0;
        this._taskSeparator.visible = show;
        this._taskHeading.visible = show;
        if (this._taskHeadingLabel) {
            this._taskHeadingLabel.text = titles.length > 1
                ? `正在执行的任务（${titles.length}）`
                : '正在执行的任务';
        }

        for (let i = 0; i < this._taskItems.length; i++) {
            const item = this._taskItems[i];
            const title = i < visibleCount ? titles[i] : null;
            item.visible = title !== null;
            item.can_focus = title !== null;
            if (title === null)
                continue;
            item._titleLabel.text = title;
            if (typeof item._titleLabel.set_tooltip_text === 'function')
                item._titleLabel.set_tooltip_text(title);
            if (typeof item.set_accessible_name === 'function')
                item.set_accessible_name(`正在执行：${title}，点击唤起 DeepSeek Harness Web`);
        }

        const overflow = Math.max(0, titles.length - visibleCount);
        if (this._taskOverflow) {
            this._taskOverflow.visible = overflow > 0;
            if (this._taskOverflowLabel) {
                this._taskOverflowLabel.text = overflow > 0
                    ? `另有 ${overflow} 个正在执行的任务，打开 Web 查看` : '';
            }
        }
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
