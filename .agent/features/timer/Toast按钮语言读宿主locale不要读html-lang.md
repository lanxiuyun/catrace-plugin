# Toast 按钮语言读宿主 locale

`background.mjs` 以前读 `document.documentElement.lang`。插件后台 WebView 的 `index.html` 写死 `lang="en"`，中文界面到点卡会变成中文标题 + 英文按钮。

用 `plugin.i18n.getLocale()`（宿主 DB `locale`）。`zh*` → 知道了 / 稍后提醒 / 忽略；否则英文。测试通知也遵循宿主语言。卡片内展开时长选项，不使用可能超出 Toast 窗口边界的 Portal。

修改插件时同步更新 `manifest.version`（见 `SKILL.md`）。插件中心按版本号提示更新。
