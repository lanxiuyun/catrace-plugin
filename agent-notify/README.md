# Agent 通知（agent-notify）

把原来宿主内置的 Agent 通知做成外置插件。启用后 sidecar 监听 `127.0.0.1:23456`：

- `POST /state`：会话状态 → 右下角小窗
- `POST /permission`：阻塞式权限审批（Claude http hook）

设置里可给 Claude / ZCode / Codex / Gemini / Kimi 安装 hook，配置 Pi / pi-web 的 Webhook 扩展，并为 OpenCode 写入进程内插件。默认关闭。启用 = 信任本目录代码（含 sidecar）。需要本机 Node.js；Pi 扩展要求其宿主运行环境支持 Node.js ≥ 22.18。
设置里可给 Claude / ZCode / Codex / Gemini / Kimi 安装 hook，配置 Pi / pi-web 的 Webhook 扩展，并为 OpenCode 写入进程内插件。默认关闭。启用 = 信任本目录代码（含 sidecar）。需要本机 Node.js；Pi 扩展要求其宿主运行环境支持 Node.js ≥ 22.18。

## Pi / pi-web

1. 使用 Catrace 26.11.16 或更新版本，在插件中心安装并启用新版 Agent 通知；从旧 Vue 版升级的用户按宿主提示重新安装插件。在设置的「Agent 联动」找到 Pi，点击「安装 Hook」。
2. 安装器检测 **Catrace 进程环境**中的 `npm --version`：可用时在 Pi `settings.json` 声明 `npm:pi-webhook`，由 Pi 启动/重载时完成包安装；不可用时明确报错，不修改 Pi 配置，不下载 GitHub 备用包。Node.js 与 npm 并非必然同时可用，请确保 Catrace 的 PATH 可以找到 npm。
3. 后续由 Pi 安装失败时，应查看 Pi 的包加载错误；不会自动声称已加载成功。已有安装升级需在对应 Pi 环境执行 `pi update` 并重启/重载 Pi，本插件不自动更新扩展。
4. 接收地址为 `http://127.0.0.1:23456/pi`，复用现有 Hook HTTP 服务，仅本机可访问，不另开监听端口；安装器向 Pi `webhook.json` 添加 `catrace-agent-notify` 接收端及随机 Bearer 凭据。默认不发送回复正文或工作目录。
5. 重启 Pi / pi-web，或使用其扩展重载功能；首次加载后执行 `/webhook test catrace-agent-notify`。收到测试卡片才表示接收链路验证过。列表的「已配置」仅表示配置写入成功，不代表扩展已经加载。
6. Pi 与其他 Agent 共用下方的「事件通知策略」，不再提供独立的 Pi 开关区。安装时订阅全部受支持事件，由 Catrace 统一决定不通知 / 自动消失 / 常驻；策略改动立即在 Catrace 生效，无需 Pi 重载。开始任务、恢复交互、会话关闭和任务取消负责清理旧卡；取消事件不弹卡、不响铃，也不提供通知策略选项。等待交互**仅提醒，不提供允许/拒绝远程审批**，普通对话提问也不等于触发等待事件。

配置目录默认 `~/.pi/agent`，尊重 **Catrace 进程继承的** `PI_CODING_AGENT_DIR`。同用户同目录的 Pi CLI / pi-web 共享配置；如两者运行于不同机器、用户或目录，需要分别配置，远程服务器不能连接本机回环地址。端口与其他 Agent 共用 Catrace 进程环境 `CATRACE_AGENT_NOTIFY_PORT`（默认 23456）；修改后重新安装 Pi Hook 来更新 URL。

默认不发送正文或工作目录。若手动修改 Pi `webhook.json`，需要在各 Pi 会话执行 `/webhook reload`。安装保留其他包、目标及设置，修改已有文件前保存 `.catrace.bak`；配置损坏、总开关关闭或接收端超限时拒绝写入。卸载只删除 `catrace-agent-notify` 接收端，保留通用扩展包和其他接收端；Pi 重载前已入队事件可能继续到达。

pi-webhook 0.1.2 或更新版本会发送会话名称和跳转元数据，卡片显示 `Pi · 会话名称`，未命名显示 `Pi · 未命名会话`。默认会发送会话名称和跳转元数据，请避免在名称中放秘密。网页来源通过 pi-web 官方运行记录精确匹配服务 PID 后识别，点击「前往会话」由 Toast 直接使用宿主 `plugin.shell.openExternal` 在系统浏览器打开会话链接（可能新开标签页，不走只限设置页的 sidecar RPC）；未匹配时按终端 Pi 尝试捕获父进程链定位窗口，不保证终端标签页、分屏或远程进程定位。旧发送端不带跳转信息时仍无法跳转，仅更新 Catrace 不够。自动生成的会话名称可能晚于首次完成通知。

鉴权文件位于插件 `runtime/cache/pi-webhook.token`，不要分享它或带凭据的 `webhook.json`/备份。插件目录若被完整替换导致凭据丢失，请重新安装 Pi Hook 同步新凭据。新接收服务启动失败不影响旧 23456 端口的 Agent Hook。

## OpenCode

OpenCode 用进程内插件而非配置文件 hook。在设置的「Agent 联动」找到 OpenCode，点击「安装 Hook」会把一个自包含的 `catrace-agent-notify.js` 写入 OpenCode 全局插件目录 `<配置目录>/plugins/`；OpenCode **重启后**才会加载。无需 npm install，也不新增监听端口。

- 检测目录为 `~/.config/opencode`（也可用 **Catrace 进程继承的** `OPENCODE_CONFIG_DIR` 覆盖），另外检查 `~/.opencode` 是否存在；未检测到配置目录时设置页只标记、不提供安装。
- 插件把 `session.created`→`SessionStart`、开始本轮任务（V1 `message.updated` 用户消息 / V2 `session.execution.started`）→`UserPromptSubmit`、完成（V1 `session.idle` / V2 `session.execution.succeeded`）→`Stop`、失败（V1 `session.error` / V2 `session.execution.failed`）→`StopFailure`、`permission.asked`→`PermissionRequest`、V2 `form.created`→`Notification`（等待回答），POST 到复用现有服务的 `/state`（body 带 `agentId:'opencode'`）。V2 事件的字段在 `event.data`（V1 在 `properties`），cwd 还会从 `event.location.directory` 取；额度耗尽/API 失败会带上 `error.message` 弹 error 级卡片。注意：**V2 运行时并不发送 schema 里声明的 `session.idle`**，完成只走 `execution.succeeded`（失败走 `execution.failed`，中断 `execution.interrupted` 不通知）。工具调用事件不通知。「事件通知策略」和其他 Agent 共用，改动立即生效。
- **后台子代理去重**：OpenCode V2 的后台任务/子代理是带 `parentID` 的 child session。插件跟踪子会话血缘和运行状态：子会话的会话开始、开始思考、完成、失败不通知，避免与父会话唤醒后的完成重复；父会话在有直接子会话运行时的 `session.execution.succeeded` 视为等待期假完成，不上报，等子任务结束、父会话最终完成时只提示一次。若所有直接子会话结束后 5 秒内父会话没有发出新的完成事件，插件会补发一次延迟的完成通知，避免一直收不到通知。子会话的权限请求和问答仍正常通知。
- **会话标题与目录跟踪**：从 `session.created` / `session.updated` / `session.renamed` 和事件 `location.directory` 缓存会话标题与目录；插件 `setup` 时异步用 `ctx.session.list` 预加载已有会话信息，缺失元数据的事件只异步触发 `ctx.session.get` 补全、不阻塞当前通知（避免 OpenCode 结束中会话读取挂起导致后续通知丢失），后续事件即使不带 `location` 也沿用该会话的缓存，不退回当前插件实例的 `ctx.location`，避免多 OpenCode 项目/并行会话时卡片目录或标题串错。
- **前台静默**：事件到达时检测 OpenCode TUI 所在终端窗口是否在前台，并通过活动标签/窗口标题匹配当前 Session 标题；只有前台确实对应本会话时才不 POST `/state`。Windows 使用 PowerShell + UI Automation 活动标签标题；macOS 使用 `osascript`/`lsappinfo` + `ps`；Linux X11 使用 `xdotool`/`xprop` + `ps`，无 `DISPLAY` 的 Wayland 或工具缺失时按未确定处理。多个 OpenCode 标签页/窗口并存时不会因另一个 OpenCode 在前台而吞掉后台会话通知；无法匹配标题或检测失败时照常通知。

### macOS / Linux 支持

- **通用通知链路**：sidecar HTTP、权限审批、事件归一化、标题缓存、Hook 安装器（Claude / Codex / Gemini / Kimi / ZCode）、Pi / pi-web 与 OpenCode 事件上报均使用 Node 标准 API，可在 macOS / Linux 运行；提示音由宿主 `plugin.audio.play` 决定。
- **前往会话**：Windows 保留窗口枚举 + Windows Terminal UI Automation 标签选择；macOS 新增 `focus-macos.mjs`（`ps` 找终端进程 + AppleScript 激活，Terminal 按标题选标签）；Linux X11 新增 `focus-linux.mjs`（`wmctrl -lpG` / `xdotool` 查找 PID/标题并激活窗口）。Wayland 无 `DISPLAY` 或缺少工具时返回失败，UI 显示“未能定位窗口”。
- **OpenCode TUI 进程链**：macOS / Linux 通过 `ps -axo pid=,ppid=,comm=,args=` 识别命令行不含 `serve` 的 `opencode` 进程并爬祖先链。
- **限制**：macOS / Linux 的终端标签页切换受各终端脚本能力限制（目前 Terminal.app 尽量按标题选标签，其他终端只激活窗口）；Wayland / 缺少系统工具时前台静默可能退化为始终通知。跨平台逻辑用 Node 单测覆盖解析与脚本构建，仍需各系统实机验证。
- **权限仅状态提醒**：`permission.asked` 弹「需要你批准」卡片，没有允许/拒绝按钮，需回 OpenCode 终端确认；不走阻塞式 `/permission`，也不改 `permission.mjs` 的审批链路。
- 单个插件文件同时兼容 OpenCode V1（命名导出 / `server()`）与 V2（`id`/`setup()` + `ctx.event.subscribe`）。若某个版本对插件格式有额外校验，以 OpenCode 启动日志为准。
- 安装前若目标文件已存在且不是本插件写入的（无 `catrace-agent-notify:managed` 标记），会拒绝覆盖；更新前留 `.catrace.bak`。卸载只删带该标记的自身文件。端口沿用 `CATRACE_AGENT_NOTIFY_PORT`，修改后需重新安装以更新插件内的端口。

## 验证

```bash
node --test agent-notify/runtime/*.test.mjs
```

在仓库根目录执行。测试包含配置保留、npm 检测及缺失时无备用下载、鉴权、请求大小限制、重试去重、多会话和 sidecar HTTP → JSONL 联调；实际桌面卡片观感仍需宿主验证。

旧内置配置键 `plugin_config:agent` **不会**自动迁过来，请重新装 hook。

## 代码结构

- `ui.mjs` / `settings.mjs`：宿主按单文件 Blob 加载，不能 `import` 兄弟模块
- `runtime/main.mjs`：sidecar 入口（HTTP + JSONL）
- `runtime/hook-data.mjs`：hook JSON → CatraceHookData
- `runtime/pid-chain.mjs`：会话进程链捕获
- `runtime/permission.mjs`：权限审批 / elicitation
- `runtime/focus-windows.mjs`：Windows 前往会话窗口聚焦
- `runtime/focus-macos.mjs` / `runtime/focus-linux.mjs`：macOS AppleScript / Linux X11 前往会话窗口聚焦
- `runtime/hooks/`：各 Agent 的 hook 安装器
- `runtime/pi-config.mjs`：Pi 配置合并、备份、凭据及订阅
- `runtime/pi-package.mjs`：npm 可用性检测（仅 npm 安装，无备用下载）
- `runtime/pi-webhook.mjs`：共享 HTTP 服务的 `/pi` 路由处理、鉴权、请求限制与协议适配；不创建服务器
- `runtime/pi-navigation.mjs`：网页会话链接/终端 PID 校验
- `runtime/opencode-config.mjs`：OpenCode 插件安装/卸载/检测，生成 V1+V2 双兼容的自包含插件源码并 POST `/state`
- `runtime/hook.cjs`：Agent 侧 hook 脚本
- `runtime/sound.mjs`：提示音模式解析
- `assets/agent-notify.wav`：内置提示音
