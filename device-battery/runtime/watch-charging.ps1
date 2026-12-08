# device-battery resident charging watcher (Windows).
#
# Spawned by the sidecar once a reminder card is on screen. Holds the device's
# query channel open and reports charging status every IntervalMs so the card
# can be dismissed within seconds of the device starting to charge (instead of
# waiting for the next scheduled poll).
#
# One device per watcher instance:
#   - container GUID  -> Rapoo dongle charge channel (binding discovered once)
#   - 12-hex MAC      -> Bluetooth PnP battery property; a level rise of >=3
#                        is treated as charging (Windows publishes no charging
#                        flag on those nodes)
#
# stdout: one JSON line per tick, {"type":"charging-status","id":...,"battery":..,"charging":..}
#         fatal problems emit {"type":"fatal","reason":...} and exit.
# Lifetime: self-exits after MaxSeconds; the sidecar kills it on shutdown or
# once the card is gone.
#
# NOTE: this file MUST keep its UTF-8 BOM (PS 5.1 reads BOM-less scripts as ANSI).
param(
    [string]$DeviceId = '',
    [int]$MaxSeconds = 1800,
    [int]$IntervalMs = 2000
)

$ErrorActionPreference = 'Stop'

function Emit([hashtable]$o) {
    [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress))
}

# Load the shared helper (cache DLL first, compile fallback otherwise).
$csPath = Join-Path $PSScriptRoot 'rapoo-query.cs'
$cacheDir = Join-Path $PSScriptRoot 'cache'
$cacheDll = Join-Path $cacheDir 'RapooQuery.dll'
try {
    # 缓存失效判定：rapoo-query.cs 比缓存 DLL 新就重编译
    $csText = [IO.File]::ReadAllText($csPath)
    $dllFresh = $false
    if (Test-Path $cacheDll) {
        $dllTime = (Get-Item $cacheDll).LastWriteTimeUtc
        $csTime = (Get-Item $csPath).LastWriteTimeUtc
        $dllFresh = $dllTime -ge $csTime
    }
    if ($dllFresh) {
        try {
            Add-Type -Path $cacheDll | Out-Null
        } catch {
            if (-not ('RapooQuery' -as [type])) { throw }
        }
    } else {
        try {
            New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null
            Add-Type -TypeDefinition $csText -OutputAssembly $cacheDll | Out-Null
            Add-Type -Path $cacheDll | Out-Null
        } catch {
            Add-Type -TypeDefinition $csText -Language CSharp | Out-Null
        }
    }
    if (-not ('RapooQuery' -as [type])) { throw 'RapooQuery 类型加载失败' }
} catch {
    Emit @{ type = 'fatal'; reason = 'type-load: ' + $_.Exception.Message }
    exit 1
}

try {
    $DeviceId = ($DeviceId -replace '[{}]', '').Trim()
    $deadline = (Get-Date).AddSeconds($MaxSeconds)

    if ($DeviceId -match '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-') {
        # OGM ONE: a matching FA61 cable is enough to treat FA60 as charging.
        $collections = [RapooQuery]::EnumerateAllCollections()
        $isXenta = $false
        foreach ($c in $collections) {
            if ($c[1] -eq '1d57' -and $c[2] -eq 'fa60' -and $c[8] -eq 'OGM ONE' -and ($c[9] -replace '[{}]', '') -eq $DeviceId) { $isXenta = $true; break }
        }
        if ($isXenta) {
            Add-Type -TypeDefinition ([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'drivers-xenta.cs'))) | Out-Null
            while ((Get-Date) -lt $deadline) {
                $wiredIds = [XentaQuery]::WiredReceiverIds([RapooQuery]::EnumerateAllCollections())
                $charging = $wiredIds -contains ('{' + $DeviceId + '}')
                Emit @{ type = 'charging-status'; id = $DeviceId; battery = $null; charging = $charging }
                if ($charging) { exit 0 }
                Start-Sleep -Milliseconds $IntervalMs
            }
            exit 0
        }
        # ---- Rapoo dongle: open channel once, discover binding once, loop ----
        $ch = [RapooQuery]::FindChargeChannel($DeviceId)
        if (-not $ch) {
            Emit @{ type = 'fatal'; reason = 'no-channel' }
            exit 0
        }
        $inLen = [int]$ch[1]
        $outLen = [int]$ch[2]
        $h = [RapooQuery]::OpenChannel($ch[0])
        try {
            $binding = [RapooQuery]::DiscoverBinding($h, [uint16]$inLen, [uint16]$outLen)
            if (-not $binding) {
                Emit @{ type = 'fatal'; reason = 'no-binding' }
                exit 0
            }
            while ((Get-Date) -lt $deadline) {
                $pct = 0; $chg = 0
                $ok = [RapooQuery]::QueryOnce($h, $inLen, $outLen, $binding, [ref]$pct, [ref]$chg)
                if ($ok) {
                    Emit @{ type = 'charging-status'; id = $DeviceId; battery = $pct; charging = ($chg -gt 1) }
                } else {
                    # 无应答：鼠标休眠或转有线模式，交由 sidecar 决定下一步
                    Emit @{ type = 'charging-status'; id = $DeviceId; battery = $null; charging = $false }
                }
                Start-Sleep -Milliseconds $IntervalMs
            }
        } finally {
            [RapooQuery]::CloseChannel($h)
        }
    } elseif ($DeviceId -match '^[0-9A-Fa-f]{12}$') {
        # ---- Bluetooth: poll the battery DEVPROPKEY; a level rise >=3 = charging ----
        $escaped = [Regex]::Escape($DeviceId)
        $nodes = Get-PnpDevice -PresentOnly | Where-Object { $_.InstanceId -match $escaped }
        $instanceIds = @($nodes | ForEach-Object { $_.InstanceId })
        if (-not $instanceIds.Count) {
            Emit @{ type = 'fatal'; reason = 'no-node' }
            exit 0
        }
        $base = -1
        while ((Get-Date) -lt $deadline) {
            $pct = $null
            foreach ($iid in $instanceIds) {
                try {
                    $p = Get-PnpDeviceProperty -InstanceId $iid -KeyName '{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2' -ErrorAction SilentlyContinue
                    if ($p -and $null -ne $p.Data) { $pct = [int]$p.Data; break }
                } catch { }
            }
            if ($null -ne $pct) {
                $charging = $false
                if ($base -ge 0 -and ($pct - $base) -ge 3) { $charging = $true }
                if ($base -lt 0) { $base = $pct }
                Emit @{ type = 'charging-status'; id = $DeviceId; battery = $pct; charging = $charging }
            } else {
                Emit @{ type = 'charging-status'; id = $DeviceId; battery = $null; charging = $false }
            }
            Start-Sleep -Milliseconds $IntervalMs
        }
    } else {
        Emit @{ type = 'fatal'; reason = 'bad-id' }
    }
} catch {
    Emit @{ type = 'fatal'; reason = $_.Exception.Message }
}
