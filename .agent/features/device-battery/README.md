# 设备电量插件（device-battery）

蓝牙耳机 / 键盘等外设电量过低时弹 Catrace toast 提醒。轮询、阈值判定、publish 全部在 sidecar；无 background、无自定义卡片（默认卡）。设置页可调阈值 / 频率、立即检测、按设备静音。

## 涉及文件

- `device-battery/runtime/main.mjs` — sidecar 编排：轮询定时器、`query` / `setConfig` / `status` RPC、`op:publish` 低电量事件、`runtime/state.json` 提醒闩
- `device-battery/runtime/logic.mjs` — 纯逻辑：配置归一、`bucketFor` / `decideNotify`（每设备每档位一次 + 回充复位）、`selectableDevices`
- `device-battery/runtime/query-battery.ps1` — Windows 电量探针（只读，结果走 UTF-8 临时文件）
- `device-battery/runtime/drivers-xenta.cs` — OGM ONE 接收器的被动电量帧读取
- `device-battery/settings.mjs` — React 设置页（`__CATRACE_SETTINGS_UI__` 卡片 + HeroUI Slider/NumberField）
- `device-battery/react-ui.test.mjs` / `device-battery/runtime/logic.test.mjs` — 回归（含真机 PS 冒烟，非 Windows 自动 skip）

## 电量怎么读（关键技术结论）

### 路线 1：蓝牙（纯 PS，无 WinRT）

- **数据源 = PnP 设备节点上的 DEVPROPKEY `{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2`**（0–100 字节）。Windows 自己把蓝牙电量写在这里：BLE 写在 `BTHLE\DEV_<MAC>` 容器节点，经典蓝牙写在免提等服务节点（`BTHENUM\{0000111E-...}_LOCALMFG&...\..._<MAC>_C00000000`）。通过 `RapooQuery.ReadDeviceProperty` 调用 `CM_Locate_DevNodeW` / `CM_Get_DevNode_PropertyW` 读取本地属性；CoD 使用同一接口（`2BD67D8B-8BEB-48D5-87E0-6CDA3428040A` pid 10）。逐节点的 `Get-PnpDeviceProperty` 在部分机器会长时间阻塞，导致整次查询超过 sidecar 的 90 秒超时，已有读数也无法返回。
- **不要走 `System.Devices.AepBatteryLevel`**——这个名字在本机 propsystem 未注册，`FindAllAsync` 会报 "Property key syntax error"；正确别名是 `System.Devices.BatteryLife`。但 AEP 属性包与 GATT 读值在 PowerShell 5.1 都会撞 WinRT 编组坑：
  - IBuffer 转换失败（`DataReader.FromBuffer` 收到 `System.__ComObject`）；
  - 属性值是 `IReference<T>` 装箱，PS 解不出（打印为空）。
  - .NET Framework 的 WinRT 投影本可自动解箱，但 `Add-Type` 无法引用 winmd（0x80131047）。所以 PnP 路线是唯一的纯 PS 路径。

### 路线 2：雷柏 2.4G dongle（问答式查询）

- **雷柏 dongle 不主动广播状态帧**——监听 15s+ 都收不到任何帧；只有收到查询命令才回。上游 YangYifan-upc/PeripheralBattery 的「被动收帧」之所以能用，前提是官方驱动在旁边轮询。
- **VT9 系列 dongle（PID 1411 实测）协议**：厂商通道 usage page 0xFF00 / **usage 0x000E**（COL05，in=33/out=33）。同步句柄 `WriteFile` 发 **[0x06, 0xA5, 0xAA]**（33 字节，尾部补零；0xAA 是文档化的只读电量命令），随后 `HidD_GetInputReport`（buffer[0] 预填写入 id）读响应：**[0x01, 充电状态, 电量百分比]**，充电状态 1=未充电、>1=充电中，百分比 ≤100。实测响应 `01 01 0D` = 未充电 13%。
- 不同固件代的写入 report id 不同（vt9 文档是 0xBA、其免提通道 inLen=32；本机是 0x06/inLen=33），所以两种 id 候选都试，只认格式合法的应答；magic 0xFF（vt9 的 0x4191 变体）也一并试。
- **只发 0xAA 电量查询命令**，不发任何配置/EEPROM 写命令（vt9 注释明确 0xAA 只读）。
- 参考：Chaliang300/vt9（MIT，充电通道与命令格式）、YangYifan-upc/PeripheralBattery（MIT，19 字节状态帧布局）。上游 ZGMFX01A/Wireless-Device-Battery-Monitor 许可证仅个人学习，不可搬代码。

### 踩过的坑（都修掉了，别再踩）

- **PS 5.1 读无 BOM 的 UTF-8 脚本按 ANSI/GBK 解**，中文注释会把 here-string/代码啃坏 → `query-battery.ps1` 必须带 UTF-8 BOM；内嵌 C# 保持纯 ASCII，CodeDom 编译不依赖文件编码。
- **overlapped 句柄上同步 WriteFile（OVERLAPPED=NULL）→ err 87**；同步写要用 `CreateFile` flags=0 的独立句柄。
- **同步 ReadFile 挂起时从另一线程 CloseHandle 会死锁**（进程假死）→ 需要取消时用 overlapped IO + `CancelIoEx`；本插件最终用同步短查询避开了整类问题。
- `HidD_GetInputReport` 返回时 buffer[0] 会被驱动替换成应答自己的 report id（请求 0x06 回来是 0x01），解析要按内容模式而不是请求 id 定位。
- HIDP_CAPS 实际布局是 **Usage 在前、UsagePage 在后，长度字段全是 ushort**（网上常见 ULONG 版本会读出乱值）。
- `-f` 格式化时 JSON 字面 `{}` 要转义/改拼接，否则 "输入字符串的格式不正确"。

## 节点分组与命名

- 蓝牙：按实例 ID 里**最后一段 12 位十六进制**分组（真 MAC 或容器哈希）；同名设备（左右耳）加末 4 位后缀：`Hack70-1 (0955)`。
- 雷柏：id = 容器 GUID（换配对会变，静音列表随之失效，可接受）；名字按同容器有无鼠标/键盘普通集合推断：`雷柏无线鼠标`。
- 判「没在用」vs「不支持」：无电池设备（音箱等）不出现在列表里；提醒闩（每设备每档位一次、回升 threshold+5% 复位、充电中跳过）保证不刷屏。
- **严重电量卡 sticky=true**（红色常驻，需手动关闭）。宿主 sticky 合同要求 dismiss 后不再重发同一张——提醒闩天然满足：关掉后同一档位不会再 publish，回升复位后才可能再弹。
- **充电收卡链路**（宿主 sidecar 协议原生支持，`plugin_sidecar.rs`）：publish 带 `requestId` → 宿主回 `result.eventId` → sidecar 把 `deviceId -> [{eventId, bucket}]` 存进 `runtime/state.json`；轮询发现设备 `charging=true` 就对每个 eventId 发 `op:"resolve"`（宿主校验事件归属，只关自己的卡；对已关闭的卡是静默 no-op），同时复位该设备提醒闩。宿主在用户手动关卡后回 `op:"resolved"` 回执，sidecar 借此清掉对应追踪。
- **加速复查**：有卡挂着时 `schedulePoll` 用 `FAST_POLL_MS`（45s），并把 `cards` 的 key 列表作为 `-Only` 传给探针做**定向快查**（跳过无关 BT 节点 + 只查雷柏通道）；编译产物缓存在 `runtime/cache/RapooQuery.dll`（`.gitignore` 已覆盖，cs 比 dll 新自动重编译），单次定向查询 ~0.7s（全量 15-20s）。卡清空（收卡/用户关闭）回到用户配置的间隔。
- **常驻充电监视器（watch-charging.ps1）**：卡片上屏（publish 拿到 eventId）后按 deviceId 拉起，2 秒/次直查充电状态——雷柏侧保持通道句柄打开 + binding 发现一次后循环 QueryOnce；蓝牙侧轮询 DEVPROPKEY，电量回升 ≥3 视为充电。发现 charging=true → `onChargingDetected`（收卡+复位闩+停监视器）。watcher 30 分钟自熄；stdout JSON 行协议 `{"type":"charging-status",...}`，fatal 行上报原因。C# 共享代码抽在 `runtime/rapoo-query.cs`（两个 PS 脚本都读它）。**未验证点：鼠标插线充电后 dongle 是否仍应答**——若插线后 RF 断开导致查询无应答，卡不会自动消失，需再加「有线模式 USB 出现即收卡」的兜底。

## 自定义提醒卡（ui.mjs，2026-11-29）

- 卡片 = **单行极简**（用户定稿）：设备类型图标（Lucide 风格内联 SVG）+ 设备名 + **电池图形**（外壳/电极/随电量伸缩的填充块，填充色 currentColor 继承 .batt 的严重度配色：low=warning、critical=error，正常=中性文字色）+ 百分比；倒计时条（非 sticky 卡才有，`--toast-auto-hide-ms` 驱动、hover 暂停；sticky 常驻卡无条）；无正文文案。长条形电量轨道已废弃（用户点名「太长没用」）。`--ct-*` token 适配深浅色，类名 `db-card` 前缀。
- **apple-design 打磨（26.11.29.8）**：层级=名字 700/-0.01em、百分比 0.9375rem/700 tabular；电量条挂载充入动画（scaleX 0→1，cubic-bezier(0.32,0.72,0,1)，compositor-only）与宽度更新过渡 450ms；关闭按钮 :active scale(0.94)（pointer-down 反馈）；倒计时条按桶位着色；`prefers-reduced-motion` 下全部动画换成静态/淡态。
- 图标 = **官方 Lucide 路径**（ISC 许可，lucide-icons/lucide，strokeWidth 2），用户点名「用图标库的图标」，不再手画。设置页与卡片两处 blob 各自持有同款，改动要同步。
- **「键盘」类目提示需要真 HID 证据**：TWS 耳机（Hack70）的 BLE Appearance 会谎报 0x03C1 键盘，GATT 里也有 1812 服务壳但**没有 HID\ 功能子集合**。判定规则：CoD/Appearance 报键盘 → 仅当设备存在 `HID\{00001812|00001112...}_...<MAC>&COL` 功能实例才给键盘，否则回退蓝牙兜底图标（RK-100 真键盘有 COL01-04 ✓，Hack70 无 ✗，实测分流正确）。注意 HID\ 实例被 BT 入口过滤器排除，要在 `Get-BluetoothDevices` 里单独枚举后置扫描。
- **图标三层解析**（优先级从高到低）：① 设置页手动指定（`config.deviceKinds[deviceId]`，点击设备旁的「图标」chip 循环切换，切回「自动」即删除覆盖）→ ② 系统类目提示 `device.kind`（PS 端 `Convert-BtKind`：经典蓝牙读 `DEVPKEY_Bluetooth_ClassOfDevice`、BLE 读注册表 `LEAppearance`，按蓝牙 SIG 主/次类映射）→ ③ 名字关键词（`deviceKindOf`）→ 兜底蓝牙图标。
- **山寨设备会谎报类目**：Hack70 耳机的 LEAppearance 报 0x03C1（键盘）、荣耀耳机 CoD 也不可靠——所以系统提示只是中间层，手动覆盖是最终裁决，且提示错误只影响图标不影响数据。
- `ui.mjs` 的 ensureStyles 必须在组件渲染时调用（漏了就裸奔：SVG 按自然尺寸渲染成巨图）；svg 根节点带显式 width/height 双保险。
- payload 字段：`deviceId`、`deviceName`、`kind`、`battery`、`bucket`、`charging`、`preview`（test 卡）。
- manifest 需 `"main": "ui.mjs"`；Card 导出 default/Card，props `event/isHovered`，关闭走 `onClose()`。
- 设置页设备列表用**行式布局**（dev-list/dev-row/dev-main/dev-kind，来自用户对流式 chip 的差评）：左设备名+电量（点=静音），右侧**图标按钮**直接显示卡片会用的图标（手动指定时实线蓝框强调；「自动」态显示解析结果），点=循环切换，落 `config.deviceKinds`。
- 测试 harness 两个坑：① effect 里的异步链（mount 的 config→status→setDevices）要**下一轮 flush 的 render 才体现**——flush 用 200 轮排空且测试里 flush 双份；② vm realm 的数组断言要展开一层。UI 断言别用 `text()` 匹配带 title 属性的节点（title 会混进文案）。

## 已知边界

- 全量查询包含设备枚举和接收器等待，通常需要数秒至十几秒；蓝牙属性通过本地接口读取，不再逐节点调用 WMI。
- OGM ONE（`1D57:FA60`）只监听 usage page `000A`、5 字节输入的状态集合，不发送命令。帧 `03 model 40 state percent`，state 1=电池供电、2=外接电源、3=充电；连续两帧一致才采纳，避免重连瞬间的假 100%。读取最长 5.5 秒，超时取消并等待 IO 结束后释放资源，无帧则不生成电量。设备 id 使用容器 GUID，名称保留 HID 产品名。协议资料：Attack-Shark-Battery-KDE、daeoxide/attackshark-battery-windows（MIT）。本机实测 OGM ONE 7%、Sofle 100%。
- **充满后的档位帧**：model byte `00` 且第 3 字节 ≥ `0x10` 时，第 3 字节高半字节表示四档电量，第 4 字节不是百分比。`0x10/0x30/0x70/0xF0` 档位分别映射为 25/50/75/100%，低半字节会因固件版本变化但可忽略；例如 `03 00 40 F7 0A` 是 100%，旧解析会误报为 10%。未知高半字节直接丢弃，不回退到第 4 字节。该规则与 BatteryHub v2.7 的修复和同型号 issue #792 一致。
- **OGM ONE 使用 0–10 档**：该产品的普通帧实测为 `03 00 40 01 0A`，`0A` 表示满电；充电前 `07` 表示 70%。按 HID 产品名 `OGM ONE` 将普通档位乘 10，其他共享 `1D57:FA60` 接收器的型号仍按 0–100 解析。产品名匹配避免把同名接收器协议套到其他鼠标。
- **OGM ONE 插线即视为充电**（用户指定规则）：检测到 `1D57:FA61` 有线 HID 节点，就将唯一的 OGM ONE `FA60` 接收器标记为 `charging=true`，沿用接收器 id 收起旧卡并复位提醒闩。有线端不返回电量时 `battery=null`，设置页只显示「充电中」，不补造百分比。定向查询、手动查询和常驻 watcher 共用 `XentaQuery.WiredReceiverIds`；watcher 每 2 秒检查节点，拔线后下一次检测恢复无线电量读取。多个 OGM ONE 接收器同时存在时不推断线缆归属。
- Keychron K15 Pro 等蓝牙键盘没有电量读数时，只要根节点 `IsConnected`（`83DA6326-97A6-4088-9453-A1923F573B29` pid 15）为真且设备类别（`78C34FC8-104A-4ACA-9EA4-524D52996E57` pid 90）包含 `Input.Keyboard`，仍显示在列表中，标注「已连接 · 未提供电量」并使用键盘图标。`battery=null` 不参与低电量提醒。本机 K15 Pro 的 PnP 属性与标准 HID 输入/Feature 值均无电量数据；系统能显示连接和名称不代表提供百分比。
- 鼠标休眠时 dongle 可能查不到应答（vt9 同样处理为「等待设备回复」），该轮无读数，不误报。
- 闩状态存 `runtime/state.json`（已 gitignore）；进程重启后同一低档位会再提醒一次。
- sidecar 超时 90s；非 Windows 平台 `query` 返回 `unsupported`，不建定时器。
- 其它品牌 2.4G（Razer、ATK 等）二期从 BatteryHub 继续移植。

## 驱动框架（2026-11-29 起）

- `runtime/rapoo-query.cs` = 共享核心（HID 枚举原语 + `EnumerateAllCollections` 通用枚举 + 雷柏驱动）；`drivers-logitech.cs`、`drivers-hidbatt.cs` 各自是一个静态 `Collect()` 返回设备列表。query-battery.ps1 用 `Add-CachedCSharp`（cs 比 dll 新自动重编译）逐个加载后合并结果，`-Only` 过滤对所有驱动生效。
- **罗技 HID++**（drivers-logitech.cs，移植自 BatteryHub `src/drivers/logitech.rs`，GPL-3.0 → AGPL-3.0，协议事实源自 Solaar）：短通道=FF00:0001 outLen 7、长通道=FF00:0002 outLen 20（Bolt 特例 0xFF43）；`Hidpp.Request` 写后双通道读回匹配（0x10/0x11、idx、b2/b3，错误 0xFF/0x8F）；根 feature 0x0000 解析特性索引；电池特性依次试 0x1004/0x1000/0x1001/0x1F20（电压→锂电曲线插值，G 耳机曲线按 PID 区分——当前移植先走通用曲线）；接收器槽位 0xB5（Unifying 0x20+n-1、Bolt 0x50+n、扩展序列号 0x30+n-1）+ 通知位 0x00 bit0 + 0x41 连接通知；无槽位则 ping 0xFF（直连/蓝牙）或 1..6；HID++ 1.0 设备（ping 回错误 0x01）走寄存器 0x81/0x0D 与 0x81/0x07。设备 id 优先 `logi:unit:<unitid>`（0x0003），睡眠设备保 key 的持久化（BatteryHub 的 issue #586 机制）未移植。
- **HidBatt**（drivers-hidbatt.cs）：GUID_DEVICE_BATTERY 枚举 + IOCTL_BATTERY_QUERY_TAG/INFORMATION/STATUS（0x00290040/44/48），BATTERY_INFORMATION.FullChargedCapacity 偏移 20、BATTERY_STATUS.PowerState 位 0x8=充电中；只查白名单 VID/PID（当前 QCY H3 Pro 3654:4A55），避免把笔记本电池/UPS 当外设。
- **注意**：罗技驱动在本机无接收器，未真机验证过电池读取（冒烟仅确认无设备时安静退出）；等用户插优联/罗技设备后验证。

