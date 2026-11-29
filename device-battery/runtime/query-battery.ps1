# device-battery sidecar query script (Windows).
#
# Two read paths:
# 1. Bluetooth: battery percentage from PnP device nodes under DEVPROPKEY
#    {104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2 (BLE container nodes + Classic
#    service nodes such as Hands-Free). Built-in cmdlets only.
# 2. Rapoo 2.4G dongles: the vendor collection with usage 0x000E accepts a
#    read-only battery query command; the dongle answers on the same channel.
#    Command/response format documented by Chaliang300/vt9 (MIT) for VT9
#    dongles: write [reportId, 0xA5, 0xAA], the answer carries
#    [0x01, charge(1=discharging,>1=charging), percent]. Re-implemented here;
#    the write report id differs per firmware generation (0x06 / 0xBA observed),
#    so both candidates are tried and only a well-formed answer is accepted.
#    These dongles do NOT broadcast status frames on their own, so a passive
#    listener alone never sees anything.
#
# NOTE: this file MUST keep its UTF-8 BOM. Windows PowerShell 5.1 reads BOM-less
# scripts with the ANSI code page, which corrupts non-ASCII comments/strings.
# NOTE: the C# block stays pure ASCII so CodeDom compiles never depend on
# script encoding.
#
# Result is written as UTF-8 JSON to -OutFile (file round-trip avoids console
# code-page mojibake for non-ASCII device names).
# -Only <id[,id...]>: targeted query for a fast re-check while reminder cards
# are on screen. Accepts Bluetooth MAC groups and Rapoo container GUIDs; the
# compiled helper assembly is cached under runtime/cache/ to keep it snappy.
param([string]$OutFile, [string]$Only = '')

$ErrorActionPreference = 'Stop'
$K_BATT = '{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2'
$DEBUG = ($env:CATRACE_BATTERY_DEBUG -eq '1')

$onlyIds = @()
if ($Only) {
    $onlyIds = @($Only -split ',' | ForEach-Object { ($_ -replace '[-{}]', '').ToUpperInvariant() } | Where-Object { $_ })
}
# Only 为空 = 全量；否则只查这些设备（MAC 或容器 GUID，剥掉花括号/连字符后比对）
function Test-Only([string]$id) {
    if ($onlyIds.Count -eq 0) { return $true }
    $flat = ($id -replace '[-{}]', '').ToUpperInvariant()
    return $onlyIds -contains $flat
}

function Write-Result([string]$json) {
    [IO.File]::WriteAllText($OutFile, $json, [Text.UTF8Encoding]::new($false))
}

# ---------------------------------------------------------------------------
# C# helper lives in rapoo-query.cs (shared with watch-charging.ps1). ASCII
# only, so CodeDom compiles never depend on script encoding.
# ---------------------------------------------------------------------------
$csPath = Join-Path $PSScriptRoot 'rapoo-query.cs'
$cs = [IO.File]::ReadAllText($csPath)

# ---------------------------------------------------------------------------
# Path 1: Bluetooth PnP node battery
# ---------------------------------------------------------------------------
# 蓝牙设备类别提示：经典蓝牙读 DEVPKEY_Bluetooth_ClassOfDevice，BLE 读注册表
# LEAppearance（GAP 外观码）。山寨设备会谎报，这里只做提示；名字关键词与
# 用户手动指定（deviceKinds）优先。
function Convert-BtKind([string]$InstanceId, [string]$Mac, [bool]$HasRealHid) {
    try {
        if ($InstanceId -like 'BTHENUM\DEV_*' -or $InstanceId -like 'BTHLE\DEV_*') {
            $p = Get-PnpDeviceProperty -InstanceId $InstanceId -KeyName 'DEVPKEY_Bluetooth_ClassOfDevice' -ErrorAction SilentlyContinue
            if ($p -and $null -ne $p.Data) {
                $cod = [int]$p.Data
                $major = ($cod -shr 8) -band 0x1F
                $minor = ($cod -shr 2) -band 0x3F
                if ($major -eq 4) {
                    if ($minor -eq 4) { return 'speaker' }
                    if ($minor -in 1, 2, 5, 6) { return 'headset' }
                } elseif ($major -eq 5) {
                    $k = $minor -band 7
                    # 「键盘」提示必须设备真有 HID 功能集合：不少 TWS 耳机的
                    # BLE Appearance 会谎报 0x03C1（键盘），没有 HID 集合就不给。
                    if ($k -in 1, 3) { if ($HasRealHid) { return 'keyboard' } }
                    if ($k -eq 2) { return 'mouse' }
                    if ($k -in 4, 5) { return 'gamepad' }
                }
            }
        }
        $leKey = "HKLM:\SYSTEM\CurrentControlSet\Services\BTHPORT\Parameters\Devices\$Mac"
        $le = (Get-ItemProperty -Path $leKey -ErrorAction SilentlyContinue).LEAppearance
        if ($null -ne $le) {
            $ap = [int]$le
            # 同 CoD：Appearance 谎报键盘的耳机太多，无 HID 集合不给键盘
            if ($ap -eq 0x03C1) { if ($HasRealHid) { return 'keyboard' } }
            if ($ap -eq 0x03C2) { return 'mouse' }
            if ($ap -in 0x03C3, 0x03C4) { return 'gamepad' }
            if ($ap -ge 0x0401 -and $ap -le 0x0405) { return 'headset' }
            if ($ap -ge 0x0406 -and $ap -le 0x04FF) { return 'speaker' }
        }
    } catch { }
    return ''
}
function Get-BluetoothDevices {
    $byMac = @{}
    $realHidByMac = @{}
    $nodes = Get-PnpDevice -PresentOnly | Where-Object {
        $_.InstanceId -like 'BTHENUM*' -or $_.InstanceId -like 'BTHLE*'
    }
    foreach ($d in $nodes) {
        if ($d.InstanceId -match '([0-9A-Fa-f]{12})(?!.*[0-9A-Fa-f]{12})') {
            $mac = $Matches[1].ToUpperInvariant()
        } else {
            continue
        }
        if (-not (Test-Only $mac)) { continue }
        if ($d.InstanceId -like 'HID\*' -or $d.InstanceId -like 'HIDCLASS*') {
            $realHidByMac[$mac] = $true
        }
        $batt = $null
        try {
            $p = Get-PnpDeviceProperty -InstanceId $d.InstanceId -KeyName $K_BATT -ErrorAction SilentlyContinue
            if ($p -and $null -ne $p.Data) { $batt = [int]$p.Data }
        } catch {
            $batt = $null
        }
        $entry = $byMac[$mac]
        if (-not $entry) {
            $entry = [ordered]@{
                id = $mac
                name = [string]$d.FriendlyName
                battery = $batt
                status = [string]$d.Status
                instanceId = [string]$d.InstanceId
                source = 'bluetooth'
                kind = ''
            }
            $byMac[$mac] = $entry
        } else {
            if ($null -ne $batt) {
                $entry.battery = $batt
                $entry.instanceId = [string]$d.InstanceId
            }
            if ($d.InstanceId -like 'BTHLE\DEV_*' -or $d.InstanceId -like 'BTHENUM\DEV_*') {
                $entry.name = [string]$d.FriendlyName
            }
        }
        if (-not $entry.kind) {
            $hint = Convert-BtKind ([string]$d.InstanceId) $mac ($realHidByMac.ContainsKey($mac))
            if ($hint) { $entry.kind = $hint }
        }
    }
    # 真 HID 功能集合：HID 类实例被上面的入口过滤排除，单独枚举一遍。
    # 1812 = BLE HID 服务，1112 = 经典蓝牙 HID 服务；只有真键盘/鼠标才有。
    $hidNodes = Get-PnpDevice -PresentOnly | Where-Object {
        $_.InstanceId -like 'HID\*' -and $_.InstanceId -match '00001812|00001112'
    }
    foreach ($h in $hidNodes) {
        if ($h.InstanceId -match '([0-9A-Fa-f]{12})(?!.*[0-9A-Fa-f]{12})') {
            $realHidByMac[$Matches[1].ToUpperInvariant()] = $true
        }
    }
    foreach ($entry in $byMac.Values) {
        $hint = Convert-BtKind ([string]$entry.instanceId) ([string]$entry.id) ($realHidByMac.ContainsKey([string]$entry.id))
        if ($hint) { $entry.kind = $hint }
    }
    return @($byMac.Values | Where-Object { $null -ne $_.battery } | ForEach-Object { $_ })
}

# ---------------------------------------------------------------------------
# Path 2+: 驱动层（C# 驱动文件 + 统一编译缓存）
# ---------------------------------------------------------------------------
# 编译缓存：Add-Type 每次进程内编译约 1-2 秒；落到 runtime/cache/ 的 DLL 后续
# 直接加载（目录已被 .gitignore 覆盖）。cs 比 DLL 新就重编译。
$cacheDir = Join-Path $PSScriptRoot 'cache'

# 加载一个 C# 驱动文件（带缓存）；返回该类型是否可用。
function Add-CachedCSharp([string]$CsPath, [string]$DllPath, [string]$TypeName) {
    try {
        if (('' + $TypeName) -as [type]) { return $true }
        $dllFresh = $false
        if (Test-Path $DllPath) {
            $dllTime = (Get-Item $DllPath).LastWriteTimeUtc
            $csTime = (Get-Item $CsPath).LastWriteTimeUtc
            $dllFresh = $dllTime -ge $csTime
        }
        if ($dllFresh) {
            try {
                Add-Type -Path $DllPath | Out-Null
            } catch {
                if (-not (($TypeName) -as [type])) { throw }
            }
        } else {
            try {
                New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null
                $csText = [IO.File]::ReadAllText($CsPath)
                Add-Type -TypeDefinition $csText -OutputAssembly $DllPath | Out-Null
                Add-Type -Path $DllPath | Out-Null
            } catch {
                $csText = [IO.File]::ReadAllText($CsPath)
                Add-Type -TypeDefinition $csText -Language CSharp | Out-Null
            }
        }
        return (($TypeName) -as [type]) -ne $null
    } catch {
        $script:LastTypeLoadError = $_.Exception.Message
        return $false
    }
}

$coreLoaded = Add-CachedCSharp (Join-Path $PSScriptRoot 'rapoo-query.cs') (Join-Path $cacheDir 'RapooQuery.dll') 'RapooQuery'
if (-not $coreLoaded) {
    $errJson = ($script:LastTypeLoadError | ConvertTo-Json -Compress)
    Write-Result ('{"ok":false,"error":' + $errJson + '}')
    exit 1
}
$rapooLoaded = $coreLoaded
$logiLoaded = Add-CachedCSharp (Join-Path $PSScriptRoot 'drivers-logitech.cs') (Join-Path $cacheDir 'LogitechDriver.dll') 'LogitechDriver'
$hidbattLoaded = Add-CachedCSharp (Join-Path $PSScriptRoot 'drivers-hidbatt.cs') (Join-Path $cacheDir 'HidBattDriver.dll') 'HidBattDriver'

$devices = New-Object 'System.Collections.Generic.List[object]'
foreach ($d in (Get-BluetoothDevices)) { $devices.Add($d) }

$debugChannels = ''
try {
    foreach ($ans in [RapooQuery]::QueryRapoo()) {
        if ($ans.Percent -lt 0) { continue }
        $rapooId = if ($ans.Container) { $ans.Container } else { 'rapoo:' + $ans.RawHex }
        if (-not (Test-Only $rapooId)) { continue }
        if ($ans.HasMousePeer) { $name = '无线鼠标' }
        elseif ($ans.HasKbdPeer) { $name = '无线键盘' }
        else { $name = '无线外设' }
        $name = "雷柏$name"
        $charging = $ans.ChargeStatus -gt 1
        $id = $rapooId
        $devices.Add([ordered]@{
            id = $id
            name = $name
            battery = $ans.Percent
            charging = $charging
            status = 'OK'
            instanceId = ''
            source = 'rapoo-query'
        })
        if ($DEBUG) { $debugChannels = $ans.RawHex }
    }
} catch {
    if ($DEBUG) { $debugChannels = 'query-error: ' + $_.Exception.Message }
}

# 驱动：罗技 HID++（优联/Bolt/Lightspeed/有线/蓝牙）
try {
    if ($logiLoaded) {
        foreach ($d in [LogitechDriver]::Collect()) {
            if (-not (Test-Only $d.Id)) { continue }
            $devices.Add([ordered]@{
                id = $d.Id
                name = $d.Name
                battery = $d.Percent
                charging = $d.Charging
                status = 'OK'
                instanceId = ''
                source = $d.Source
            })
        }
    }
} catch {
    if ($DEBUG) { $debugChannels = ($debugChannels, ('logi-error: ' + $_.Exception.Message) -join ' | ') }
}

# 驱动：HidBatt IOCTL（白名单 USB 设备）
try {
    if ($hidbattLoaded) {
        foreach ($d in [HidBattDriver]::Collect()) {
            if (-not (Test-Only $d.Id)) { continue }
            $devices.Add([ordered]@{
                id = $d.Id
                name = $d.Name
                battery = $d.Percent
                charging = $d.Charging
                status = 'OK'
                instanceId = ''
                source = $d.Source
            })
        }
    }
} catch {
    if ($DEBUG) { $debugChannels = ($debugChannels, ('hidbatt-error: ' + $_.Exception.Message) -join ' | ') }
}

# Same-name twins get an id suffix to stay distinguishable. Last 4 chars: MAC
# twins differ at the end (0955/0956), and so do container GUIDs.
$array = @($devices.ToArray())
$dupes = $array | Group-Object name | Where-Object { $_.Count -gt 1 }
foreach ($g in $dupes) {
    foreach ($item in $g.Group) {
        $flatId = ($item.id -replace '[-{}]', '')
        $suffix = $flatId.Substring($flatId.Length - 4).ToUpperInvariant()
        $item.name = '{0} ({1})' -f $item.name, $suffix
    }
}

$parts = @()
foreach ($item in $array) { $parts += ($item | ConvertTo-Json -Compress -Depth 3) }
$payload = '{"ok":true,"devices":[' + ($parts -join ',') + ']'
if ($DEBUG) {
    $payload += ',"debug":{"rapoo":' + ($debugChannels | ConvertTo-Json -Compress) + '}'
}
$payload += '}'
Write-Result $payload
exit 0
