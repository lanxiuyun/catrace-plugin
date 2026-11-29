# 设备电量（device-battery）

蓝牙耳机、蓝牙键盘等外设电量过低时，在 Catrace 桌面弹一张提醒卡；充电回升后自动复位，不会反复打扰。

## 能读哪些设备

| 设备类型 | 支持情况 |
|---|---|
| 蓝牙耳机 / 音箱 / 键盘 / 鼠标（BLE） | ✅ 只要 Windows 设置里能看到电量，这里就能提醒 |
| 经典蓝牙设备的免提/耳麦节点 | ✅ Windows 上报的电量直接读取 |
| 雷柏 VT 系列 2.4G 接收器（VT9 / VT9PRO / VT1 等） | ✅ 通过厂商通道的只读电量查询命令直接问 dongle |
| 罗技 HID++（优联 / Bolt / Lightspeed / 有线 / 蓝牙，G 耳机） | ✅ 从 BatteryHub 移植，特性自动发现，无需按型号适配 |
| USB 模式走 Windows HidBatt 的设备（如 QCY H3 Pro） | ✅ 按白名单读系统电池接口 |
| 其它品牌 2.4G 接收器（Razer、ATK、Ajazz 等约 100 个厂商） | 🚧 二期从 BatteryHub（GPL）继续移植 |
| 手机 / 平板 | ❌ 不向电脑上报电量 |

## 工作方式

- 启用后插件后台进程（sidecar）每 10 分钟（可调 1–120 分钟）读一次电量，全程静默；
- **提醒卡上屏后，常驻监视器每 2 秒盯一次该设备的充电状态**——插上充电 2–5 秒内卡片自动消失（另有 45 秒定向复查兜底）；
- 蓝牙设备读 Windows 自己记录的电量；雷柏 dongle 走只读的电量查询命令（不发任何配置写命令）；
- 电量 ≤ 低电量阈值（默认 20%）弹黄色提醒卡（自动消失），≤ 严重电量（默认 10%）升级为**红色常驻卡**（需手动关闭）；
- **插上充电，对应的提醒卡自动消失**，充电期间不再打扰；拔线后若仍在低档会重新提醒；
- **提醒卡一眼认设备**：按设备类型显示图标（鼠标/键盘/耳机/音箱/手柄），电量条按严重度变色；图标识别错了可在设置页点「图标」手动指定；
- 每台设备每个档位只提醒一次，回升到阈值 +5% 以上才复位；
- 同一台设备可单独静音（设置页点击设备名）。

## 运行要求

- **Windows 10 / 11**（其他系统不执行检测）
- **Node.js**：sidecar 是 Node 进程（Catrace 提供一键安装便携 Node）

## 信任说明

启用本插件即信任其本地代码：sidecar 会运行 PowerShell 读取系统设备信息（`Get-PnpDevice` / `Get-PnpDeviceProperty`），只读电量与设备名，不联网、不上传、不写系统设置。

## 文件

```
device-battery/
  manifest.json          # 清单：事件白名单 + sidecar
  icon.svg
  settings.mjs           # 设置页（阈值 / 频率 / 设备静音 / 立即检测）
  ui.mjs                # 自定义提醒卡：设备图标 + 电量条（桶位配色）
  runtime/
    main.mjs             # sidecar：轮询、阈值判定、publish/收卡、充电监视器
    logic.mjs            # 纯逻辑：配置归一、电量分档、去重闩、设备类型归类
    rapoo-query.cs       # HID 枚举/读写原语 + 雷柏查询驱动（C#）
    drivers-logitech.cs  # 罗技 HID++ 驱动（移植自 BatteryHub，GPL-3.0 → AGPL-3.0）
    drivers-hidbatt.cs   # Windows HidBatt IOCTL 驱动（同上）
    query-battery.ps1    # 探针：蓝牙 PnP + 各驱动统一调度
    watch-charging.ps1   # 常驻充电监视器（2 秒/次）
    state.json           # 运行时产生：提醒闩 + 卡片追踪（不入库）
```
