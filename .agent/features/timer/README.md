# 定时提醒（timer）

宿主文档入口：宿主仓 `.agent/features/timer-plugin/README.md`。本仓库只记插件包内约定。

## 调度与状态

- `interval`（含旧间隔规则和护眼提醒）累计宿主已结算的活跃分钟，当前是否活跃用 `plugin.activity.getMinute()`（旧宿主退回 `get()`）。记录时间戳是分钟末，按对应分钟的开始判断时段；缺失记录不算活跃。休息重置使用 `getLastRealRest()`，阈值跟随久坐提醒的休息时长。护眼提醒固定开启重置。旧版只存自然时间锚点，首次迁移从零累计。
- `fixed` 按自然时间循环，空闲也触发。到期时不在生效时段则顺延到下个时段开始，不逐条补发。
- `daily` 每天最多 8 个时间点。默认只在目标分钟触发；开启 `wait_active` 后，同一天错过的多个时间点在恢复活跃且处于生效时段时合并提醒一次，不补昨天的提醒。「恢复活跃」与稍后提醒到期是否在座用此刻口径 `plugin.activity.getNow()`，不再用「这一分钟累计活跃过 15 秒」代替。
- `once` 在指定时间触发一次，`once_at` 为 Unix 秒，应用未运行时错过的提醒下次启动补发。再次使用需编辑成新的未来时间。
- 循环规则支持周一至周五（不判断法定调休）和 `[start_time, end_time)` 时段。跨夜窗口按开始日归属。更改调度选项或重新启用时更新 `started_at`，废弃旧进度及延迟；只改文案、音量、颜色不影响进度。
- 后台启动即检查，随后按分钟结算点及下一次到期时间唤醒。调度与动作串行写入 `plugin.storage` 的 `runtime`，按规则 ID 保存进度、下次时间、延迟与常驻卡状态；`__history` 记录最近 50 条正式提醒。设置页只读运行数据，约 5 秒刷新一次，配置只写规则，不覆盖插件总开关。

## 卡片操作

- `ack` 确认并从此刻重新计算间隔。右上角 × 发送 `dismiss` 表示忽略，自动收起由宿主回传 `dismissed` 表示未确认，两者均不从关闭时间重新计时。
- `snooze_1/5/10/15/30` 延后并持久化，期间合并同一规则的其他触发。到期仍遵守生效时段；开启「回来后提醒」的定点规则还要等 `getNow()` 此刻活跃。常驻卡未处理前不再触发，重启后静默恢复；非终止动作通过同去重键的 `payload.dismiss` 收卡，并关闭临时信号事件。
- 测试卡使用独立 `reminder.timer.preview:<id>` 和 `payload.preview`，按钮仅演示收卡，不创建延迟、不改变真实计时或历史。

## Toast 按钮语言

到点 publish 的按钮 label 必须用 `plugin.i18n.getLocale()`，禁止 `document.documentElement.lang`。后台窗共用宿主 `index.html`（`lang="en"`），会把中文界面的按钮打成 `Got it` / `Snooze 5m` / `Skip`。

规则自定义 title/body 保持原文；设置页「测试」与正式通知按同一套 `reminderActions` 生成动作，并传递 `payload.locale` 供卡片展示。

详见 [Toast按钮语言读宿主locale不要读html-lang.md](Toast按钮语言读宿主locale不要读html-lang.md)。
