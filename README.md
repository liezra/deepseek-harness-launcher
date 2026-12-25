# DeepSeek Harness 桌面启动器

为 Fedora / GNOME 上的 DeepSeek Harness 提供桌面入口：点击图标后，在**后台 tmux 终端**里启动 `dsh web`，并在**专用的 Firefox 窗口/配置文件**中打开带登录 token 的 Web 界面。右上角的鲸鱼托盘已升级为**仪表盘**，显示账户余额、Harness 版本、当前模型/版本与推理等级，以及正在执行的任务；点击任务即可唤起 Web。关闭该窗口后服务继续在后台运行，再次点击图标即可重新唤醒；托盘或通知栏里的**彻底退出**会停止后台服务与终端，并**只关闭 DSH 自己的网页窗口**，不影响其他 Firefox 窗口或标签页。

## 安装

```bash
git clone https://github.com/liezra/deepseek-harness-launcher.git
cd deepseek-harness-launcher
bash install.sh
```

安装脚本不需要 root，所有路径都由当前用户的 `$HOME` 动态推导，不依赖具体用户名或设备名。它会安装到当前用户目录，并自动：

- 安装 `~/.local/bin/dsh-webctl`（后台服务管理器）
- 安装应用图标与 `~/.local/share/applications/dsh-web.desktop`
- 在桌面目录放一份 `DeepSeek Harness.desktop`
- 固定到 Dock（`org.gnome.shell favorite-apps`）
- 安装并启用 GNOME 顶栏托盘扩展 `dsh-web-tray@local`

依赖：Fedora / GNOME（Wayland 或 X11）、Python 3、`tmux`、Firefox；通知栏兜底还需要 `notify-send`（libnotify）。root 重启功能需要 `pkexec` / polkit 认证代理；root 终端使用 `sudo`。

> 如果 GNOME 未启用“桌面图标”显示，`~/桌面/DeepSeek Harness.desktop` 可能不会直接出现在桌面上；日常请从 Dock 或应用列表启动（Dock 图标已自动固定，可在图标上右键取消固定）。

## 使用

### 启动 / 唤醒

点击 Dock 或应用列表中的 **DeepSeek Harness**（`dsh-webctl open`）：

1. 若服务未运行，会创建私有 tmux 会话 `dsh-web`（socket 也是 `dsh-web`），在后台启动 `dsh web --no-open --host 127.0.0.1 --port 3080`。
2. 捕获 `dsh web` 打印的带 token 启动地址，并在**专用 Firefox 窗口**（独立配置目录，仅用于 DSH）中打开，自动完成登录。
3. 若服务已经在运行，只重新打开 Web 界面，不会重启服务，也不会启动第二个 Firefox 实例。

关闭 DSH 的 Firefox 窗口**不会**停止后台服务；再次点击图标会重新打开它。若启动器发现端口上已有手动启动的 DSH Web 实例，会直接接手并用默认浏览器打开（这种外部实例无法自动关闭对应标签页）。

> 之前“第一次点击后过一会儿又打开一个客户端”的问题已修复：`xdg-open` 在 GNOME 上可能阻塞较久，旧逻辑会在超时后再执行一次 `gio open`。现在正常流程只使用一次专用 Firefox 启动，且不会再对可能已打开浏览器的命令做二次兜底。

### 托盘 / 仪表盘

- **登录一次后**：右上角会出现鲸鱼图标。点击后展示仪表盘：
  - 顶栏显示 `DeepSeek Harness` 与状态（`运行中` / `运行中（root）`）以及访问地址；
  - 数据行：`账户余额`、`Harness 版本`、`当前模型`、`模型版本`、`推理等级`；
  - `正在执行的任务`：仅当有运行中的任务时出现，每行显示任务标题；**点击任务会唤起 DeepSeek Harness 的 Web 窗口**（超过 3 个任务时显示剩余数量）；
  - 操作区：打开 DeepSeek Harness（重新唤醒 Web）、打开 DSH 终端（附加到后台 tmux 会话）、重启 Web 服务、以 root 重启 DSH（弹出管理员授权框，以 root 运行整个 DSH 后台）、**彻底退出**（停止 Web 服务与后台终端、关闭 DSH 专用 Firefox 窗口，图标消失）。
- 菜单每次打开时都会向 DSH 读取一次最新数据；不会在后台持续轮询余额。若 DSH 暂时无法读取数据，对应位置显示 `—` 或“获取失败”，不会把失败显示成 0。
- **当前登录会话**：GNOME 51 只在登录时加载扩展；首次安装或**更新扩展后**都需要注销/重新登录，新的仪表盘菜单才会出现。首次安装、重新登录前的等待期间，启动器会在通知栏保留一条常驻通知（更新扩展时则继续显示旧版托盘）：
  - 点击通知正文 = 打开/唤醒 Web
  - 点击 **彻底退出** = 停止后台服务与终端（通知自动关闭）

通知/托盘图标只在服务运行时出现。**彻底退出会关闭 DSH 专用的 Firefox 窗口**，不会关闭你其他 Firefox 窗口、标签页或无关网页；此前版本遗留在默认 Firefox 里的旧 DSH 标签页不会被自动关闭（避免误关其他页面），可以手动关闭。若使用自定义 `browser` 配置或接管的是外部实例，也无法保证自动关闭对应标签页。

### 仪表盘数据与“关闭 Web 是否影响任务”

仪表盘数据从本机 DSH Web 的认证 RPC 读取（当前在 DSH `0.4.0-alpha.1` 上验证）：

- **账户余额**：来自 DSH 的 DeepSeek Account 余额查询；未登录显示“未登录”，查询失败显示“获取失败”，不会用 0 冒充失败。若账户有赠金且大于 0，会追加在余额后显示。
- **Harness 版本**：读取当前 `dsh` 安装的 `@deepseek-ai/dsh` 包版本。
- **当前模型 / 模型版本 / 推理等级**：读取 DSH 模型目录；优先使用正在运行任务的模型选择，没有运行任务时使用默认模型。模型版本来自模型提供方给出的版本标签（例如 `1214`），推理等级显示对应名称（例如 `Max`）。
- **正在执行的任务**：来自 DSH 会话列表中 `running` 的顶层会话；子任务归属于父任务，不单独列出。没有运行中任务时该区域不显示。

**关闭 Web 窗口或标签页不会中断正在执行的任务。** 任务由 `dsh web` 的 Host 进程在后台 tmux 中执行，浏览器只是查看和交互的客户端；关闭 DSH 专用 Firefox 窗口只会断开该客户端，任务会继续运行，重新打开 Web 即可看到结果。已在本机隔离实例中验证：提交任务后不保持任何 Web 客户端连接，任务仍然继续并完成。

需要注意：

- 如果任务需要你在界面上确认或回答（例如审批、提问），关闭 Web 后它会等待，直到你重新打开并处理；已经开始的模型/工具步骤仍会继续执行到需要交互或结束。
- 会让任务真正中断的是停止或重启 DSH 后台服务，例如托盘里的 **彻底退出**、**重启 Web 服务**、**以 root 重启 DSH**，以及注销/关机；这些操作会结束或重启 `dsh web` 进程。
- 关闭浏览器后不会实时收到界面通知；重新打开 Web 后会话历史会恢复。若点击任务时 DSH 专用 Firefox 窗口已关闭，`open` 会重新打开它。

> 仪表盘依赖 DSH 当前的本地 RPC 接口。如果未来 DSH 版本调整接口，余额/模型/任务可能显示 `—` 或“获取失败”，但启动、托盘、重启、退出等核心功能仍可用。DSH Web 目前没有按会话深链的 URL，因此点击任务会打开 Web 界面，而不会自动定位到该会话的滚动位置。

### 打开后台终端

托盘菜单的 **打开 DSH 终端** 或桌面图标的右键操作 **打开 DSH 后台终端** 会打开一个 Ptyxis 窗口，附加到后台会话（可以看到 `dsh web` 的启动日志与 URL）。

- 脱离终端但保持服务：按 `Ctrl-b`，再按 `d`。
- 关闭终端窗口：服务继续运行。
- 手动附加：`tmux -L dsh-web attach-session -t dsh-web`。

如果当前运行的是外部终端手动启动的 DSH（不是启动器托管的 tmux 会话），请先在托盘点 **重启 Web 服务** 切换到后台托管模式，再打开 DSH 终端。

root 模式下，菜单里的 **打开 DSH 终端** 会在终端中执行 `sudo tmux -L dsh-web-root attach-session -t dsh-web-root`，需要输入你的 sudo 密码。

### 彻底退出与重启

```bash
dsh-webctl quit       # 停止 Web 服务、后台终端、通知辅助进程
dsh-webctl restart    # 重启后台 Web 服务（不自动打开浏览器）
dsh-webctl root-restart # 以 root 权限重启 DSH（需要管理员授权）
dsh-webctl status     # 查看状态；--json 供脚本使用
dsh-webctl dashboard  # 查看仪表盘数据（余额、模型、版本、运行中任务）；--json 供脚本使用
dsh-webctl logs -n 50 # 查看启动日志；加 -f 跟踪
```

`quit` 会同时处理启动器托管实例，以及占用端口的外部 `dsh web` 进程；不会动其他程序。

### 以 root 重启 DSH

托盘菜单的 **以 root 重启 DSH**、桌面图标右键的 **以 root 重启 DSH**，或命令 `dsh-webctl root-restart` 会：

1. 通过 `pkexec` 弹出系统管理员授权框（取消则不改变当前运行状态）；
2. 停止当前用户模式/root 模式的 DSH 后台，用 root 身份启动新的 `dsh web`（后台终端为 root 的 tmux 会话 `dsh-web-root`）；
3. 若 DSH 专用 Firefox 窗口原本打开，会关闭旧窗口并重新打开已登录的 root 客户端。

root 进程沿用当前用户的 `HOME` 与 `DSH_HOME`（默认 `~/.dsh`），因此原有模型凭据、配置和会话仍然可用。退出 root 模式时，启动器会把 `DSH_HOME` 的归属权恢复给当前用户，避免切回普通用户后无法写入；但 root 期间在工作区中创建的文件仍会保持 root 所有，这是以 root 运行 DSH 的预期结果。

> **安全提示**：root 模式下的 DSH 及其终端拥有完整 root 权限，能够修改系统文件。仅在确实需要 root 权限时使用；不用时请从托盘 **彻底退出** 或重启回普通用户（`quit` 后点击桌面图标即回到普通模式）。

root 模式下，**彻底退出** 和 **重启 Web 服务** 也会通过 `pkexec` 请求管理员授权；如果取消授权，服务会保持运行。`dsh-webctl status` 会显示“root 后台托管”。

## 当前运行的手动实例

如果已经有一个手动启动的 `dsh web`（例如启动器安装前就在运行），第一次点击图标会**接手**它（`managed=false`）并打开 Web，但不会立即迁移到后台 tmux。此时：

- 托盘/通知栏的 **彻底退出** 可以直接停止这个外部实例。
- 托盘菜单的 **重启 Web 服务** 或桌面图标右键的“重启 Web 服务”会把它切换成后台 tmux 托管模式。
- “打开 DSH 终端”会先提示切换到托管模式（因为无法附加到原始终端）。
- 外部实例使用默认浏览器打开，**彻底退出不会关闭对应标签页**（启动器无法可靠区分默认浏览器里的无关页面）。如需退出时自动关闭网页，请先迁移到托管模式。
- 外部实例没有启动器捕获的 launch token，仪表盘无法读取账户余额、模型与运行中任务，这些位置会显示 `—`（Harness 版本仍可显示）；迁移到托管模式后即可完整显示。

也可以直接执行 `dsh-webctl restart` 完成迁移。迁移会短暂重启 DSH Web（当前会话连接会中断），之后由 tmux 后台终端 + 专用 Firefox 窗口托管。

## 文件与配置

| 内容 | 路径 |
| --- | --- |
| 管理器 | `~/.local/bin/dsh-webctl` |
| 桌面入口 | `~/.local/share/applications/dsh-web.desktop` |
| 桌面副本 | `~/桌面/DeepSeek Harness.desktop` |
| 应用图标 | `~/.local/share/icons/hicolor/{512x512,192x192}/apps/dsh-web.png` |
| 通知/托盘图标 | `~/.local/share/gnome-shell/extensions/dsh-web-tray@local/` |
| 可选配置 | `~/.config/dsh-web/config.json` |
| 启停日志 | `~/.local/state/dsh-web/manager.log` |
| DSH Web 日志 | `~/.local/state/dsh-web/web.log` |
| root 模式日志 | `~/.local/state/dsh-web/web-root.log` |
| DSH 专用 Firefox 配置 | `~/.local/share/dsh-web/firefox-profile/` |
| 运行时状态（含 token） | `$XDG_RUNTIME_DIR/dsh-web/state.json`，权限 `0600` |
| 仪表盘 API 凭据缓存 | `$XDG_RUNTIME_DIR/dsh-web/api-cookie.json`，权限 `0600`，随服务停止/重启清理 |
| 卸载脚本 | `~/.local/share/dsh-web/uninstall.sh`（仓库根目录也有 `uninstall.sh`） |

默认配置（安装时生成，可手动修改）：

```json
{
  "port": 3080,
  "host": "127.0.0.1",
  "workdir": "~"
}
```

安装脚本会把当前用户的真实 `$HOME` 写入配置；示例中的 `~` 也会被管理器展开为主目录，可放心按自己的环境修改。

可选字段：

- `dsh_bin`：指定 `dsh` 可执行文件；未设置时自动查找 `~/.local/bin/dsh`、PATH，以及最新的 npx 缓存。
- `browser`：自定义浏览器命令（URL 会追加到参数末尾），例如 `"firefox --new-tab"`。**设置后会关闭专用 Firefox 窗口模式**，退出时只能停止后台，不能保证自动关闭对应网页。未设置时，托管模式使用专用 Firefox 窗口/配置；外部实例回退到 `xdg-open`。
- `session` / `tmux_socket`：默认均为 `dsh-web`。
- `start_timeout`：等待 Web 就绪的秒数，默认 60。
- `root_session` / `root_tmux_socket`：root 模式的 tmux 会话与 socket，默认均为 `dsh-web-root`。

环境变量可临时覆盖：`DSH_WEB_PORT`、`DSH_WEB_HOST`、`DSH_WEB_WORKDIR`、`DSH_WEB_DSH_BIN`、`DSH_WEB_BROWSER`、`DSH_WEB_FIREFOX_PROFILE`、`DSH_WEB_STATE_DIR`、`DSH_WEB_LOG_DIR`、`DSH_WEB_NOTIFY=0`（关闭通知/通知栏辅助进程）。

> 修改 `port` 后浏览器需要重新登录：新端口对应新的 authority cookie，但 `open` 会使用新生成的 token URL 自动完成登录。若只是想让当前手动实例迁移到托管，建议先 `restart`，无需改端口。

## 工作原理

- 管理器在独立的 tmux socket `dsh-web` 上运行，不会碰用户自己的 tmux 会话。
- 每次启动都会轮转 `web.log`，解析 `dsh web: http://127.0.0.1:3080/?token=...`；状态文件 `state.json` 同时保存对外 URL 和带 token 的入口地址，权限仅当前用户可读。
- 托管模式的网页在独立 Firefox 配置目录（`~/.local/share/dsh-web/firefox-profile/`）中打开；`quit` 只终止匹配该配置目录的 Firefox 进程，因此不会影响其他 Firefox 窗口。该配置首次打开时由启动器写入 `user.js` 关闭欢迎页/默认浏览器检查等干扰项。
- root 模式通过 `pkexec` 调用 `dsh-webctl _root-start` / `_root-stop`，使用 root 的 tmux socket `dsh-web-root`；root 进程的输出同时写入 `web-root.log`，管理器从中解析 token URL 并安排浏览器打开。
- 仪表盘命令 `dashboard` 使用 `state.json` 中的带 token 入口地址，通过 DSH 的 `/connect` 换取一个仅用于本地 API 的凭据并缓存到私有运行目录；随后调用本机 DSH 的 `account/getBalance`、`models/catalog`、`session/list` RPC 汇总余额、模型信息与运行中任务。该凭据不会写入日志或仓库，服务停止/重启时自动清理；查询失败只影响对应字段显示，不影响后台服务与启动器其他功能。
- 托盘扩展监听 `$XDG_RUNTIME_DIR/dsh-web/state.json`；服务运行才显示鲸鱼图标，停止即隐藏。每次打开菜单时，扩展异步执行 `dsh-webctl dashboard --json` 并更新仪表盘；点击任务只是调用 `dsh-webctl open` 唤起 Web。在 GNOME 51 上，首次安装或更新扩展后需要下一次登录才会被 Shell 加载。
- 升级或更换扩展 UUID 时，安装脚本与新扩展启用过程会自动清理旧的 `dsh-web-tray@*` 启用项，避免出现重复托盘图标。
- 通知栏辅助进程（`dsh-webctl _notify`）通过 `notify-send` 显示带“彻底退出”动作的常驻通知，监听动作后调用 `dsh-webctl open` 或 `quit`；它只在托盘扩展尚未激活时运行，登录后自动退出。
- 启动器只监听 `127.0.0.1`，不对外暴露 DSH Web。

## 排查

- **点击图标没反应**：运行 `~/.local/bin/dsh-webctl status` 和 `~/.local/bin/dsh-webctl logs -n 80`；管理器错误也会记录在 `manager.log`。
- **端口被其他程序占用**：`status` 与通知会指出 PID/进程名；修改 `~/.config/dsh-web/config.json` 的 `port`，或在释放端口后重试。
- **登录后仍无顶栏图标**：确认 `gnome-extensions info dsh-web-tray@local` 状态为 `ACTIVE`，并查看 `journalctl --user -b | grep dsh-web-tray`。如果刚安装完成，请注销并重新登录一次。
- **通知栏按钮不见了**：通知被手动清除后，重新点击一次桌面图标即可恢复。
- **浏览器要求连接令牌**：仅发生在接管外部实例时（没有 token URL）。点托盘/通知栏的 **重启 Web 服务** 后重新打开，启动器会自动使用新 token。
- **仪表盘显示 `—` / “获取失败” / 看不到正在执行的任务**：确认当前是托管模式、DSH 已登录 DeepSeek 账号且服务正常运行；可运行 `dsh-webctl dashboard`（或加 `--json`）查看。外部实例没有 launch token，无法读取这些数据，点 **重启 Web 服务** 迁移即可。若只有余额失败而模型/任务正常，通常是 DeepSeek 账户接口暂时不可用；失败不会被显示成 0。
- **更新后右上角菜单还是旧样式**：GNOME Shell 在登录时加载扩展代码；注销并重新登录一次后新仪表盘才会出现（当前会话不会重新加载扩展 JS）。
- **右上角没有鲸鱼图标 / 扩展状态为 ERROR**：运行 `gnome-extensions info dsh-web-tray@local` 查看状态；可再用 `gdbus call --session --dest org.gnome.Shell.Extensions --object-path /org/gnome/Shell/Extensions --method org.gnome.Shell.Extensions.GetExtensionErrors dsh-web-tray@local` 查看错误。GNOME 51 会缓存已加载的扩展代码，更新扩展或修复后必须注销并重新登录一次；此时 `dsh-webctl dashboard` 仍可正常读取后台数据。
- **点击任务后打开了 Web，但没有自动定位到该任务**：DSH Web 目前不支持按会话深链，点击任务会唤起 Web；打开后在会话列表中选择对应任务即可。
- **“以 root 重启”没反应或提示授权失败**：确认系统有可用的 polkit 认证代理；取消管理员授权不会改变当前服务。需要 root 时可在终端直接运行 `dsh-webctl root-restart` 查看错误。
- **root 模式下退出仍提示授权**：停止 root 服务必须通过 pkexec，属于正常行为；取消授权会保留服务与网页。
- **退出后 DSH 网页没有关闭**：确认使用的是托管模式 + 默认专用 Firefox 配置（未设置自定义 `browser`，不是外部接管实例）；早期版本留在默认 Firefox 里的 DSH 标签页不会被自动关闭。
- **首次点击仍打开两个客户端**：确认已安装最新版 `dsh-webctl`；新版本正常流程不会再在 `xdg-open` 超时后执行第二个浏览器启动器。

## 卸载

在仓库根目录运行：

```bash
bash uninstall.sh
```

也可以直接运行安装时放到本机的副本（即使仓库目录已被删除）：

```bash
~/.local/share/dsh-web/uninstall.sh
```

脚本会先要求确认（非交互调用可加 `--yes` 或 `-y`），然后：

- 停止后台服务、配置端口上的 DSH Web、通知辅助进程与 DSH 专用 Firefox 窗口；如果当前是 root 模式，会请求一次管理员授权（取消则继续清理文件，但可能留下 root DSH 进程，脚本会尝试再次停止并给出提示）；
- 从 GNOME 的 `enabled-extensions` / `disabled-extensions` 清除所有 `dsh-web-tray@*`（含旧版本兼容 UUID），并删除全部对应扩展目录；
- 取消 Dock 固定，删除程序、桌面入口、图标、配置、日志与运行时状态（含仪表盘 API 凭据缓存）。

如果当前 GNOME 会话里仍残留旧托盘图标，注销并重新登录一次即可；扩展目录已经删除，不会在下次登录时恢复。

## 许可

MIT License，详见 [LICENSE](LICENSE)。
