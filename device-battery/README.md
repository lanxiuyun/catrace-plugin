# 设备电量（device-battery）

蓝牙耳机、蓝牙键盘等外设电量过低时，在 Catrace 桌面弹一张提醒卡；充电回升后自动复位，不会反复打扰。

## 能读哪些设备

| 设备类型 | 支持情况 |
|---|---|
| 蓝牙耳机 / 音箱 / 键盘 / 鼠标（BLE） | ✅ 只要 Windows 设置里能看到电量，这里就能提醒 |
| 经典蓝牙设备的免提/耳麦节点 | ✅ Windows 上报的电量直接读取 |
| 雷柏 VT 系列 2.4G 接收器（VT9 / VT9PRO / VT1 等） | ✅ 通过厂商通道的只读电量查询命令直接问 dongle |
| 其它品牌 2.4G 接收器（罗技优联等） | ❌ 各家私有协议不同，暂不支持 |
| 手机 / 平板 | ❌ 不向电脑上报电量 |

## 工作方式

- 启用后插件后台进程（sidecar）每 10 分钟（可调 1–120 分钟）读一次电量，全程静默；
- 蓝牙设备读 Windows 自己记录的电量；雷柏 dongle 走只读的电量查询命令（不发任何配置写命令）；
- 电量 ≤ 低电量阈值（默认 20%）弹 `warning` 提醒，≤ 严重电量（默认 10%）升级为 `error`；
- **充电中的设备不打扰**，拔线后若仍在低档会正常提醒；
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
  runtime/
    main.mjs             # sidecar：轮询、阈值判定、publish 提醒
    logic.mjs            # 纯逻辑：配置归一、电量分档、去重闩
    query-battery.ps1    # PowerShell：PnP 节点读电池 DEVPROPKEY
    state.json           # 运行时产生：已提醒闩（不入库）
```
