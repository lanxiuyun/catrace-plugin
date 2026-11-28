# 设备电量插件（device-battery）

蓝牙耳机 / 键盘等外设电量过低时弹 Catrace toast 提醒。轮询、阈值判定、publish 全部在 sidecar；无 background、无自定义卡片（默认卡）。设置页可调阈值 / 频率、立即检测、按设备静音。

## 涉及文件

- `device-battery/runtime/main.mjs` — sidecar 编排：轮询定时器、`query` / `setConfig` / `status` RPC、`op:publish` 低电量事件、`runtime/state.json` 提醒闩
- `device-battery/runtime/logic.mjs` — 纯逻辑：配置归一、`bucketFor` / `decideNotify`（每设备每档位一次 + 回充复位）、`selectableDevices`
- `device-battery/runtime/query-battery.ps1` — Windows 电量探针（只读，结果走 UTF-8 临时文件）
- `device-battery/settings.mjs` — React 设置页（`__CATRACE_SETTINGS_UI__` 卡片 + HeroUI Slider/NumberField）
- `device-battery/react-ui.test.mjs` / `device-battery/runtime/logic.test.mjs` — 回归（含真机 PS 冒烟，非 Windows 自动 skip）

## 电量怎么读（关键技术结论）

### 路线 1：蓝牙（纯 PS，无 WinRT）

- **数据源 = PnP 设备节点上的 DEVPROPKEY `{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2`**（0–100 字节）。Windows 自己把蓝牙电量写在这里：BLE 写在 `BTHLE\DEV_<MAC>` 容器节点，经典蓝牙写在免提等服务节点（`BTHENUM\{0000111E-...}_LOCALMFG&...\..._<MAC>_C00000000`）。`Get-PnpDeviceProperty -KeyName '<fmtid> pid'` 直接可读。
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

## 已知边界

- 每次查询约 10–20 秒（逐节点 `Get-PnpDeviceProperty` + Rapoo 查询），默认 10 分钟轮询无所谓，设置页「立即检测」要等。
- 鼠标休眠时 dongle 可能查不到应答（vt9 同样处理为「等待设备回复」），该轮无读数，不误报。
- 闩状态存 `runtime/state.json`（已 gitignore）；进程重启后同一低档位会再提醒一次。
- sidecar 超时 90s；非 Windows 平台 `query` 返回 `unsupported`，不建定时器。
- 其它品牌 2.4G（罗技 HID++、Razer 等）一期不做；二期候选。

