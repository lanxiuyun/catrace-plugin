# Agent 通知插件（agent-notify）

接收 AI agent（Claude Code / Codex / ZCode / Gemini / Kimi）hook 推送的状态事件，经本地 HTTP(23456) 归一化后按事件策略弹 Catrace toast 卡；Pi / pi-web 复用同一个 HTTP(23456) 服务的 `/pi` 路由，独立鉴权且仅做状态提醒，不新增监听端口；OpenCode 作为进程内插件把状态事件 POST 到同一个 `/state`，仅状态提醒、无远程审批，插件文件需重启 OpenCode 生效；OpenCode 插件会忽略 child session（后台子代理）的状态事件、在直接子会话运行期间不报父会话等待期假完成、缓存并回填会话标题/目录（locationless 唤醒不退回插件实例 ctx.location），并在本会话所在的 OpenCode 终端活动标签处于前台时不 POST（Windows PowerShell/UIA、macOS osascript/lsappinfo、Linux X11 xdotool/xprop，Wayland/失败按未确定处理）；「前往会话」把标题带到 `/focus`，Windows Terminal 下通过 UI Automation 选中标题匹配的标签页，macOS 用 AppleScript 激活应用/Terminal 按标题选标签，Linux X11 用 wmctrl/xdotool 按 PID/标题激活窗口；Claude/ZCode 的 **PermissionRequest** 走阻塞 `/permission`。普通工具是允许/拒绝；`AskUserQuestion` 必须收集答案后带 `updatedInput` 回包，对照 clawd 的两条路见子文档。

界面中的 Agent 名称统一显示为 **Pi**（设置列表、通知卡和安装提示），仍同时支持 Pi CLI 与 pi-web，不改变接入协议。

## 涉及文件

- `agent-notify/runtime/main.mjs` — sidecar 编排：HTTP `/state` `/permission` `/focus` `/permission-decide`、sticky
- `agent-notify/runtime/hook-data.mjs` — hook JSON 归一化与会话标题缓存
- `agent-notify/runtime/pid-chain.mjs` — 会话进程链捕获；OpenCode 走 TUI 进程识别（命令行不含 `serve`）爬祖先链
- `agent-notify/runtime/pid-chain.mjs` — 会话进程链捕获；OpenCode 走 TUI 进程识别（命令行不含 `serve`）爬祖先链
- `agent-notify/runtime/permission.mjs` — 权限审批 / elicitation
- `agent-notify/runtime/focus-windows.mjs` — Windows 前往会话（按会话标题通过 UI Automation 选中 Windows Terminal 标签页）
- `agent-notify/runtime/focus-macos.mjs` — macOS 前往会话（ps 找终端进程 + AppleScript 激活/选标签）
- `agent-notify/runtime/focus-linux.mjs` — Linux X11 前往会话（wmctrl/xdotool 按 PID/标题查找并激活窗口）
- `agent-notify/runtime/preview-cards.mjs` — 设置页调试卡片 fixture，不要堆回 main
- `agent-notify/runtime/hook.cjs` — hook 脚本：stdin、事件别名、转发 `/state` 或阻塞 `/permission`
- `agent-notify/runtime/hooks.mjs` 与 `runtime/hooks/*.mjs` — 五家 agent 安装/卸载/检测
- `agent-notify/runtime/opencode-config.mjs` — OpenCode 进程内插件的安装/卸载/检测，生成 V1+V2 双兼容插件源码并 POST `/state`（含会话标题跟踪、子会话血缘/后台等待过滤与按会话匹配的跨平台前台静默）
- `agent-notify/ui.mjs` — 会话卡与权限/问答卡（宿主 Blob 加载，必须单文件）
- `agent-notify/settings.mjs` — 安装、事件策略、提示音、底部「调试卡片」
- `agent-notify/runtime/sound.mjs` — 内置/自定义/静音解析
- `agent-notify/assets/agent-notify.wav` — 内置提示音
- 协议与字段差异的完整说明：[../agent-notify/AGENT_HOOK_EVENTS.md](../../../agent-notify/AGENT_HOOK_EVENTS.md)、[../agent-notify/HOOK_DATA_NORMALIZATION.md](../../../agent-notify/HOOK_DATA_NORMALIZATION.md)

宿主侧（仓库快照安装、插件目录约定、Toast 窗口机制）见 Catrace 主仓 `.agent/`（features/agent-notification、architecture/desktop-event-os）。

## 子文档

- [Pi联动-npm安装与Webhook接收.md](Pi联动-npm安装与Webhook接收.md) — **仅 npm 安装、隐私/凭据、协议适配、多会话及验证边界**

- [会话标题-三级来源与为什么不读transcript不回写.md](会话标题-三级来源与为什么不读transcript不回写.md) — **标题策略与只读不回写的取舍**
- [toast卡观感-agent徽章品牌图标与body展开滚动.md](toast卡观感-agent徽章品牌图标与body展开滚动.md) — **徽章图标资产来源与换法、body 3行折叠/10行滚动**
- [设置页-只显示检测到的Agent与按钮状态设计.md](设置页-只显示检测到的Agent与按钮状态设计.md) — **检测标准、按钮状态定稿、sidecar 旧进程坑**
- [前往会话-进程链捕获与窗口聚焦.md](前往会话-进程链捕获与窗口聚焦.md) — **「前往会话」按钮完整链路：hook 进程链捕获、sidecar `/focus`、App 优先与 terminal 降级**
- [Toast卡片通过toastStyle选择默认或独立外壳.md](Toast卡片通过toastStyle选择默认或独立外壳.md) — **payload.toastStyle=standalone 去掉宿主默认外壳**
- [外部Toast自动消失进度条必须使用CSS动画.md](外部Toast自动消失进度条必须使用CSS动画.md) — **自动隐藏进度条用 CSS 动画，不要 JS 轮询**
- [权限审批-clawd的两种批准流程-普通工具allow-deny与AskUserQuestion多问题回传.md](权限审批-clawd的两种批准流程-普通工具allow-deny与AskUserQuestion多问题回传.md) — **clawd 对照与 agent-notify 回包**
- [AskUserQuestion卡片-预设选项与无标题textarea互斥-多题进度放右下角.md](AskUserQuestion卡片-预设选项与无标题textarea互斥-多题进度放右下角.md) — **问答卡交互：点 Other 清预设、单题不显示进度**
- [AskUserQuestion选项-左侧radio标题在上-选中细蓝边带hover.md](AskUserQuestion选项-左侧radio标题在上-选中细蓝边带hover.md) — **选项观感：radio + 上下标题描述，选中细蓝边**
- [Toast窗口不能调sidecar.request-刷新卡片不等于重启sidecar.md](Toast窗口不能调sidecar.request-刷新卡片不等于重启sidecar.md) — **Toast 用本机 HTTP；404 多半是旧 sidecar 占 23456**
- [设置页调试卡片-五种预览抽到preview-cards不要堆进main.md](设置页调试卡片-五种预览抽到preview-cards不要堆进main.md) — **设置页底部调试卡片与 fixture 抽离**
- [sidecar按职责拆文件-ui仍必须单文件blob.md](sidecar按职责拆文件-ui仍必须单文件blob.md) — **sidecar 可拆 ESM；Toast UI 不能 import 兄弟文件**
- [提示音-内置自定义静音与toast播放.md](提示音-内置自定义静音与toast播放.md) — **迁移时漏掉的提示音：设置 + `soundNonce` 播放**

## 设置页共享布局

设置入口使用最新版宿主的 `__CATRACE_SETTINGS_UI__`（`SettingsCard` / `SettingsCardRow`），控件继续使用宿主 HeroUI；没有旧宿主兼容。五组顺序为「Agent 联动 → 调试 → 事件通知策略 → 提示音 → 调试卡片」，检测到的 Agent 也使用共享 Row。卡片标题、说明、背景和相邻 Row 分隔线由宿主管理；检测备注与底部五个预览按钮保持原生节点，不参与行分隔。插件只保留提示音路径、音量、未检测标记与预览等业务局部样式，配置保存、Hook RPC 与音频行为不变。公共 props 见 [HeroUI 设置页约定](../shared-ui/hero-ui-settings.md)。

## 开发流程

修改 React 卡片与设置 → 语法与 Node 回归 → 用户要求时做实机验证 → 用户确认后在本仓库按功能提交。发布后通过插件中心安装仓库快照。
