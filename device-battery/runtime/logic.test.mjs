import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

import { DEFAULT_CONFIG, normalizeConfig, bucketFor, decideNotify, selectableDevices, deviceKindOf } from './logic.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

test('normalizeConfig fills defaults and clamps every field', () => {
  assert.deepEqual(normalizeConfig({}), DEFAULT_CONFIG)
  const wild = normalizeConfig({ threshold: 200, critical: -5, intervalMinutes: 1000, mutedDevices: ['a', 'a', ''] })
  assert.equal(wild.threshold, 50)
  assert.equal(wild.critical, 1, 'critical clamped to 1..threshold-1')
  assert.equal(wild.intervalMinutes, 120)
  assert.deepEqual(wild.mutedDevices, ['a'])
  // critical silently corrected when threshold drops below it
  const adjusted = normalizeConfig({ threshold: 6, critical: 10 })
  assert.equal(adjusted.critical, 5)
})

test('bucketFor maps levels to critical/low/recover/ok', () => {
  const cfg = { threshold: 20, critical: 10 }
  assert.equal(bucketFor(8, cfg), 'critical')
  assert.equal(bucketFor(20, cfg), 'low')
  assert.equal(bucketFor(23, cfg), 'recover')
  assert.equal(bucketFor(25, cfg), 'ok')
  assert.equal(bucketFor(100, cfg), 'ok')
})

test('decideNotify notifies once per bucket and latches through recover', () => {
  const cfg = { threshold: 20, critical: 10 }
  // first dip: notify
  assert.deepEqual(decideNotify(15, undefined, cfg), { notify: true, clearLatch: false, bucket: 'low' })
  // same bucket again: silent
  assert.deepEqual(decideNotify(14, 'low', cfg), { notify: false, clearLatch: false, bucket: 'low' })
  // crossing into critical: upgrade notify
  assert.deepEqual(decideNotify(9, 'low', cfg), { notify: true, clearLatch: false, bucket: 'critical' })
  // small recharge inside margin: keep latch, no notify, no clear
  assert.deepEqual(decideNotify(22, 'critical', cfg), { notify: false, clearLatch: false, bucket: 'recover' })
  // fully recharged: clear
  assert.deepEqual(decideNotify(30, 'low', cfg), { notify: false, clearLatch: true, bucket: 'ok' })
  // after clear, dipping again notifies again
  assert.deepEqual(decideNotify(18, undefined, cfg), { notify: true, clearLatch: false, bucket: 'low' })
})

test('normalizeConfig keeps sanitized deviceKinds overrides', () => {
  const cfg = normalizeConfig({ deviceKinds: { a: 'headset', b: 'nope', '': 'mouse' } })
  assert.deepEqual({ ...cfg.deviceKinds }, { a: 'headset' })
  const cleared = normalizeConfig({ deviceKinds: { a: '' } }, cfg)
  assert.deepEqual({ ...cleared.deviceKinds }, {})
})

test('deviceKindOf maps names to card icons', () => {
  assert.equal(deviceKindOf('雷柏无线鼠标'), 'mouse')
  assert.equal(deviceKindOf('RK-100 Keyboard'), 'keyboard')
  assert.equal(deviceKindOf('荣耀亲选耳夹式耳机'), 'headset')
  assert.equal(deviceKindOf('小爱音箱'), 'speaker')
  assert.equal(deviceKindOf('8BitDo Pro 2'), 'other')
  assert.equal(deviceKindOf(''), 'other')
})

test('selectableDevices drops batteryless entries and muted ids', () => {
  const cfg = { mutedDevices: ['a'] }
  const devices = [
    { id: 'a', name: 'A', battery: 10 },
    { id: 'b', name: 'B', battery: null },
    { id: 'c', name: 'C', battery: 55 },
    null,
    { id: 'd', name: 'D' },
  ]
  const picked = selectableDevices(devices, cfg)
  assert.deepEqual(picked.map(d => d.id), ['c'])
})

test('runtime/main.mjs stays self-contained protocol-wise (no bare console, handles shutdown)', () => {
  const source = readFileSync(new URL('./main.mjs', import.meta.url), 'utf8')
  for (const method of ['debug', 'log', 'info', 'warn', 'error']) {
    assert.ok(source.includes(`'${method}', '${method === 'log' ? 'info' : method}'`) || source.includes(method), `console.${method} redirected`)
  }
  assert.ok(source.includes("op === 'shutdown'"))
  assert.ok(source.includes("op: 'publish'"))
  assert.ok(source.includes('device-battery:low'))
  assert.ok(source.includes("method === 'test'"), 'settings 预览提醒走 sidecar test RPC')
  assert.ok(source.includes('device.charging === true'), '充电中的设备跳过提醒')
  assert.ok(source.includes('sticky: critical'), '严重电量卡常驻（sticky），低电量档自动消失')
  assert.ok(source.includes("op: 'resolve'"), '进入充电时按 eventId 收走提醒卡')
  assert.ok(source.includes('publishEvent'), 'publish 带 requestId 追踪 eventId')
  assert.ok(source.includes("op === 'resolved'"), '用户手动关卡后清理追踪')
  assert.ok(source.includes('FAST_POLL_MS'), '有卡挂着时加速复查，充电收卡不用等一个完整轮询')
  assert.ok(source.includes("'-Only'"), '快查走定向查询，只查挂卡的设备')
  assert.ok(source.includes('watch-charging.ps1'), '常驻监视器：2 秒盯一次充电状态')
  assert.ok(source.includes('ensureWatcher'), '卡片上屏即拉起充电监视器')
  const psSource = readFileSync(new URL('./query-battery.ps1', import.meta.url), 'utf8')
  assert.ok(psSource.includes('drivers-logitech.cs'), '罗技 HID++ 驱动已接入查询管线')
  assert.ok(psSource.includes('drivers-hidbatt.cs'), 'HidBatt IOCTL 驱动已接入查询管线')
})

const psSmoke = (process.platform === 'win32' ? test : test.skip)

test('charging without a percentage resolves only that receiver card and clears its latch', () => {
  const source = readFileSync(new URL('./main.mjs', import.meta.url), 'utf8')
  const charging = source.slice(source.indexOf('function onChargingDetected('), source.indexOf('function ensureWatcher('))
  const accept = source.slice(source.indexOf('function acceptDevices('), source.indexOf('function handleRequest('))
  const resolved = []
  const state = {
    cards: { mouse: [{ eventId: 'mouse-card' }], other: [{ eventId: 'other-card' }] },
    notified: { mouse: 'critical', other: 'low' }, lastDevices: [],
    resolveEvent: id => resolved.push(id), saveState() {}, stopWatcher() {}, schedulePoll() {},
  }
  runInNewContext(`${charging}\n${accept}\nacceptDevices([{ id: 'mouse', battery: null, charging: true }, { id: 'other', battery: null, charging: false }])`, state)
  assert.deepEqual(resolved, ['mouse-card'])
  assert.equal(state.cards.mouse, undefined)
  assert.equal(state.notified.mouse, undefined)
  assert.equal(state.notified.other, 'low')
  assert.equal(state.lastDevices[0].battery, null)
  assert.equal(state.lastDevices[0].charging, true)
})

test('battery recovery resolves an existing sticky card', () => {
  const source = readFileSync(new URL('./main.mjs', import.meta.url), 'utf8')
  const block = source.slice(source.indexOf('function onChargingDetected('), source.indexOf('function ensureWatcher('))
  const resolved = []
  const state = {
    cards: { mouse: [{ eventId: 'critical-card' }] },
    notified: { mouse: 'critical' }, lastDevices: [],
    resolveEvent: id => resolved.push(id), saveState() {}, stopWatcher() {}, schedulePoll() {},
  }
  runInNewContext(`${block}\nclearDeviceAlert('mouse')`, state)
  assert.deepEqual(resolved, ['critical-card'])
  assert.equal(state.cards.mouse, undefined)
  assert.equal(state.notified.mouse, undefined)
})

psSmoke('Xenta battery decoder rejects link frames and invalid readings', async () => {
  const driver = path.join(__dirname, 'drivers-xenta.cs').replaceAll("'", "''")
  const script = `
    $ErrorActionPreference = 'Stop'
    Add-Type -TypeDefinition ([IO.File]::ReadAllText('${driver}'))
    $cases = @(
      ,([byte[]]@(3, 71, 64, 1, 7))
      ,([byte[]]@(3, 71, 64, 3, 50))
      ,([byte[]]@(3, 71, 64, 1, 0))
      ,([byte[]]@(3, 16, 64, 1, 9))
      ,([byte[]]@(3, 0, 64, 16, 10))
      ,([byte[]]@(3, 0, 64, 51, 10))
      ,([byte[]]@(3, 0, 64, 115, 10))
      ,([byte[]]@(3, 0, 64, 247, 10))
      ,([byte[]]@(3, 0, 64, 135, 10))
      ,([byte[]]@(3, 71, 1, 0, 0))
      ,([byte[]]@(3, 71, 64, 1, 101))
      ,([byte[]]@(3, 71, 64, 0, 50))
      ,([byte[]]@(3, 71, 64))
    )
    $results = foreach ($r in $cases) {
      $reading = [XentaQuery]::Decode($r)
      if ($null -eq $reading) { $null } else { ,$reading }
    }
    $collections = New-Object 'System.Collections.Generic.List[string[]]'
    $receiver = [string[]]@('', '1d57', 'fa60', '0x000A', '0x0000', '5', '0', '0', 'OGM ONE', '{receiver}')
    $collections.Add($receiver)
    $wireless = @([XentaQuery]::WiredReceiverIds($collections))
    $cable = [string[]]@('', '1d57', 'fa61', '', '', '', '', '', '2.4G Wireless Mouse', '{cable}')
    $collections.Add($cable)
    $wired = @([XentaQuery]::WiredReceiverIds($collections))
    $cable[1] = '046d'
    $unrelated = @([XentaQuery]::WiredReceiverIds($collections))
    $cable[1] = '1d57'
    $second = [string[]]$receiver.Clone()
    $second[9] = '{second}'
    $collections.Add($second)
    $ambiguous = @([XentaQuery]::WiredReceiverIds($collections))
    $scaled = @([XentaQuery]::PercentFor('OGM ONE', 7), [XentaQuery]::PercentFor('OGM ONE', 10), [XentaQuery]::PercentFor('OGM ONE', 50), [XentaQuery]::PercentFor('Other mouse', 10))
    ConvertTo-Json -InputObject @{ frames = @($results); wireless = $wireless; wired = $wired; unrelated = $unrelated; ambiguous = $ambiguous; scaled = $scaled } -Depth 4 -Compress
  `
  const stdout = await new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script])
    let stdout = '', stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', reject)
    child.on('close', code => code === 0 ? resolve(stdout) : reject(new Error(stderr)))
  })
  assert.deepEqual(JSON.parse(stdout), {
    frames: [[7, 1], [50, 3], [0, 1], [90, 1], [25, 1], [50, 1], [75, 1], [100, 1], null, null, null, null, null],
    wireless: [], wired: ['{receiver}'], unrelated: [], ambiguous: [], scaled: [70, 100, 50, 10],
  })
})

psSmoke('query-battery.ps1 returns valid JSON on this machine', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'device-battery-test-'))
  const outFile = path.join(dir, 'out.json')
  const script = path.join(__dirname, 'query-battery.ps1')
  try {
    const code = await new Promise((resolve, reject) => {
      const child = spawn('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', script, '-OutFile', outFile,
      ])
      const timer = setTimeout(() => {
        child.kill()
        reject(new Error('battery probe exceeded the sidecar 90 second timeout'))
      }, 90_000)
      let stderr = ''
      child.stderr.on('data', c => { stderr += c })
      child.on('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      child.on('close', (exit) => {
        clearTimeout(timer)
        if (exit === 0) resolve(0)
        else reject(new Error(`powershell exit ${exit}: ${stderr.slice(0, 400)}`))
      })
    })
    assert.equal(code, 0)
    const parsed = JSON.parse(readFileSync(outFile, 'utf8'))
    assert.equal(parsed.ok, true)
    assert.ok(Array.isArray(parsed.devices))
    for (const device of parsed.devices) {
      // 蓝牙设备 id = 12 位 MAC；雷柏 dongle id = 容器 GUID
      assert.ok(
        /^[0-9A-F]{12}$/.test(device.id) || /^\{?[0-9A-Fa-f-]{36}\}?$/.test(device.id),
        `device id form: ${device.id}`,
      )
      assert.equal(typeof device.name, 'string')
      if (device.battery != null) {
        assert.ok(device.battery >= 0 && device.battery <= 100, `battery in range: ${device.battery}`)
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
