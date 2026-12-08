import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { DEFAULT_CONFIG, normalizeConfig, decideNotify, selectableDevices, deviceKindOf } from './logic.mjs'

// stdout 是 JSONL 协议通道：裸 console.* 会污染协议（宿主报 invalid stdout JSONL）。
// 统一改道为结构化 log op——debug 级别默认被宿主日志门槛滤掉（CATRACE_LOG_LEVEL=debug 还原）。
const __catraceEmitLog = (level, args) =>
  process.stdout.write(
    `${JSON.stringify({
      v: 1,
      op: 'log',
      level,
      message: args
        .map((a) => {
          try {
            return typeof a === 'object' ? JSON.stringify(a) : String(a)
          } catch {
            return '[unstringifiable]'
          }
        })
        .join(' '),
    })}
`,
  )
for (const [method, level] of [
  ['debug', 'debug'],
  ['log', 'info'],
  ['info', 'info'],
  ['warn', 'warn'],
  ['error', 'error'],
]) {
  console[method] = (...args) => __catraceEmitLog(level, args)
}

const pluginId = process.env.CATRACE_PLUGIN_ID || 'device-battery'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const STATE_PATH = path.join(__dirname, 'state.json')
const QUERY_SCRIPT = path.join(__dirname, 'query-battery.ps1')
const WATCH_SCRIPT = path.join(__dirname, 'watch-charging.ps1')
const QUERY_TIMEOUT_MS = 90_000
const FIRST_POLL_DELAY_MS = 8_000
/** 有提醒卡待处理时的加速复查间隔：等充电收卡不能让用户等一个完整轮询。 */
const FAST_POLL_MS = 45_000
/** 常驻监视器 2 秒一查；30 分钟自熄，防止无人处理时一直占着句柄。 */
const WATCH_MAX_SECONDS = 1800

let config = { ...DEFAULT_CONFIG }
/** deviceId -> last notified bucket ('low' | 'critical'); latch cleared on recharge. */
let notified = {}
/** deviceId -> [{ eventId, bucket }] for cards this sidecar published that may still be on screen. */
let cards = {}
let pollTimer = null
let pollInFlight = false
let lastPollAt = 0
let lastPollError = ''
let lastDevices = []
let shutdownRequested = false

const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`)
const log = (message, data, level = 'info') => send({ v: 1, op: 'log', level, message, data })

function respond(requestId, ok, result, error) {
  const message = { v: 1, op: 'response', requestId, ok }
  if (ok) message.result = result ?? null
  else message.error = error || 'request failed'
  send(message)
}

function loadState() {
  try {
    if (!fs.existsSync(STATE_PATH)) return
    const raw = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'))
    if (raw && typeof raw.notified === 'object' && !Array.isArray(raw.notified)) {
      notified = { ...raw.notified }
    }
    if (raw && typeof raw.cards === 'object' && !Array.isArray(raw.cards)) {
      cards = {}
      for (const [deviceId, list] of Object.entries(raw.cards)) {
        if (Array.isArray(list)) cards[deviceId] = list.filter((item) => item && typeof item.eventId === 'string')
      }
    }
  } catch (e) {
    log(`state.json 读取失败，按无状态处理：${e?.message || e}`, null, 'warn')
  }
}

function saveState() {
  try {
    fs.writeFileSync(STATE_PATH, JSON.stringify({ notified, cards }, null, 2), 'utf8')
  } catch (e) {
    log(`state.json 写入失败：${e?.message || e}`, null, 'warn')
  }
}

/** Host replies to a publish that carries requestId with { eventId }; remember it so
 *  the card can be resolved (dismissed) later — e.g. when the device starts charging. */
const pendingPublishes = new Map()
let publishSeq = 0

function publishEvent(event) {
  const requestId = `${pluginId}-pub-${++publishSeq}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingPublishes.delete(requestId)
      reject(new Error('publish 超时'))
    }, 5000)
    pendingPublishes.set(requestId, { resolve, reject, timer })
    send({ v: 1, op: 'publish', requestId, event })
  })
}

function handleHostResponse(message) {
  const pending = message.requestId && pendingPublishes.get(message.requestId)
  if (!pending) return
  pendingPublishes.delete(message.requestId)
  clearTimeout(pending.timer)
  if (message.ok) pending.resolve(message.result)
  else pending.reject(new Error(message.error || 'publish failed'))
}

/** Ask the host to dismiss one of our cards (owner-checked host-side). */
function resolveEvent(eventId) {
  send({ v: 1, op: 'resolve', eventId })
}

// ---------------------------------------------------------------------------
// 常驻充电监视器：一张卡 = 一个 watcher 进程（2 秒/次），插上充电 2-4 秒收卡。
// ---------------------------------------------------------------------------
const watchers = new Map()

function onChargingDetected(deviceId) {
  lastDevices = lastDevices.map((device) => device.id === deviceId ? { ...device, charging: true } : device)
  clearDeviceAlert(deviceId)
}

function clearDeviceAlert(deviceId) {
  const live = cards[deviceId]
  if (live && live.length) {
    for (const item of live) resolveEvent(item.eventId)
    delete cards[deviceId]
  }
  if (notified[deviceId]) {
    delete notified[deviceId]
  }
  saveState()
  stopWatcher(deviceId)
  schedulePoll()
}

function ensureWatcher(deviceId) {
  if (process.platform !== 'win32') return
  if (watchers.has(deviceId)) return
  log('启动充电监视器', { deviceId })
  const child = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      WATCH_SCRIPT,
      '-DeviceId',
      deviceId,
      '-MaxSeconds',
      String(WATCH_MAX_SECONDS),
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let buf = ''
  child.stdout.on('data', (chunk) => {
    buf += chunk
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx)
      buf = buf.slice(idx + 1)
      if (!line.trim()) continue
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      if (msg.type === 'charging-status' && msg.charging === true) {
        log('监视器发现设备开始充电', { deviceId, battery: msg.battery })
        onChargingDetected(deviceId)
      }
    }
  })
  child.stderr.on('data', () => {})
  child.on('exit', () => {
    if (watchers.get(deviceId) === child) watchers.delete(deviceId)
  })
  watchers.set(deviceId, child)
}

function stopWatcher(deviceId) {
  const child = watchers.get(deviceId)
  if (!child) return
  watchers.delete(deviceId)
  try {
    child.kill()
  } catch {
    /* already gone */
  }
}

function applyHostConfig(raw) {
  if (!raw || typeof raw !== 'object') return false
  const next = normalizeConfig(raw, config)
  const changed =
    next.threshold !== config.threshold ||
    next.critical !== config.critical ||
    next.intervalMinutes !== config.intervalMinutes ||
    JSON.stringify(next.mutedDevices) !== JSON.stringify(config.mutedDevices)
  config = next
  if (changed) schedulePoll()
  return true
}

/** Spawn the PowerShell probe and read its UTF-8 JSON result file.
 *  onlyIds: 非空时做定向快查（只查这些设备——蓝牙 MAC 或雷柏容器 GUID）。 */
function queryWindowsDevices(onlyIds = []) {
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: true, devices: [], unsupported: true })
  }
  const outFile = path.join(
    os.tmpdir(),
    `catrace-device-battery-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e6)}.json`,
  )
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    QUERY_SCRIPT,
    '-OutFile',
    outFile,
  ]
  if (onlyIds.length) args.push('-Only', onlyIds.join(','))
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', args)
    let stderr = ''
    let settled = false
    const finish = (fn) => {
      if (settled) return
      settled = true
      clearTimeout(killTimer)
      fn()
    }
    const killTimer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* already gone */
      }
      finish(() => reject(new Error('电量检测超时')))
    }, QUERY_TIMEOUT_MS)
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', (e) =>
      finish(() => reject(new Error(`无法启动 PowerShell：${e?.message || e}`))),
    )
    child.on('close', (code) => {
      finish(() => {
        try {
          if (!fs.existsSync(outFile)) {
            const tail = stderr.trim().split('\n').slice(-2).join(' | ')
            throw new Error(`电量脚本无输出（exit ${code}）${tail ? `：${tail}` : ''}`)
          }
          const raw = fs.readFileSync(outFile, 'utf8')
          const parsed = JSON.parse(raw)
          if (!parsed || parsed.ok !== true) {
            throw new Error(parsed?.error || '电量脚本返回失败')
          }
          resolve({ ok: true, devices: Array.isArray(parsed.devices) ? parsed.devices : [] })
        } catch (e) {
          reject(new Error(e?.message || String(e)))
        } finally {
          fs.rm(outFile, { force: true }, () => {})
        }
      })
    })
  })
}

async function pollOnce() {
  if (pollInFlight) return
  pollInFlight = true
  try {
    // 快查：只查还挂着卡的设备；卡都收完就回到全量慢查。
    const onlyIds = Object.keys(cards)
    const reply = await queryWindowsDevices(onlyIds)
    lastPollAt = Date.now()
    lastPollError = ''
    acceptDevices(reply.devices)
    if (reply.unsupported) return

    let dirty = false
    for (const device of selectableDevices(reply.devices, config)) {
      const level = Number(device.battery)
      if (!Number.isFinite(level) || level < 0 || level > 100) continue
      // 进入充电：收走这张设备还在屏上的提醒卡，并复位提醒闩——拔线后若仍在
      // 低档会重新提醒；用户手动关过的卡 resolve 是无害 no-op。
      if (device.charging === true) {
        continue
      }
      const decision = decideNotify(level, notified[device.id], config)
      if (decision.notify) {
        notified[device.id] = decision.bucket
        dirty = true
        const critical = decision.bucket === 'critical'
        publishEvent({
          eventType: 'device-battery.low',
          kind: 'device-battery',
          title: `${device.name} 电量不足 ${level}%`,
          body: critical ? '电量严重不足，请尽快充电' : '电量偏低，记得充电',
          level: critical ? 'error' : 'warning',
          sticky: critical,
          dedupeKey: `device-battery:low:${device.id}:${decision.bucket}`,
          payload: { deviceId: device.id, deviceName: device.name, kind: (config.deviceKinds && config.deviceKinds[device.id]) || device.kind || deviceKindOf(device.name), battery: level, bucket: decision.bucket },
        })
          .then((result) => {
            const eventId = result?.eventId
            if (!eventId) return
            const list = cards[device.id] || (cards[device.id] = [])
            list.push({ eventId, bucket: decision.bucket })
            saveState()
            // 新卡上屏：拉起常驻监视器盯充电状态，并把下一轮拉快兜底。
            ensureWatcher(device.id)
            schedulePoll()
          })
          .catch((e) => log(`publish 应答失败：${e?.message || e}`, { deviceId: device.id }, 'warn'))
      } else if (decision.clearLatch) {
        delete notified[device.id]
        dirty = true
        clearDeviceAlert(device.id)
      }
    }
    if (dirty) saveState()
  } catch (e) {
    lastPollError = e?.message || String(e)
    lastPollAt = Date.now()
    log(`电量检测失败：${lastPollError}`, null, 'warn')
  } finally {
    pollInFlight = false
  }
}

function currentPollMs() {
  // 有卡挂着 → 加速复查（等充电收卡）；卡清空 → 回到用户配置的节奏。
  if (Object.keys(cards).length > 0) return FAST_POLL_MS
  return Math.max(config.intervalMinutes, 1) * 60_000
}

function schedulePoll() {
  if (pollTimer) clearTimeout(pollTimer)
  if (shutdownRequested) return
  if (process.platform !== 'win32') return
  const ms = currentPollMs()
  pollTimer = setTimeout(() => {
    pollTimer = null
    void pollOnce().then(() => schedulePoll())
  }, ms)
  if (pollTimer.unref) pollTimer.unref()
}

function acceptDevices(devices) {
  lastDevices = devices
  // Cable presence can report charging without a percentage. Resolve these
  // before the battery/mute filter, using the receiver's original device id.
  for (const device of devices) {
    if (device?.charging === true) onChargingDetected(device.id)
  }
}

function handleRequest(message) {
  const method = message.method
  if (method === 'query') {
    queryWindowsDevices()
      .then((reply) => {
        if (reply.ok) acceptDevices(reply.devices)
        respond(message.requestId, true, reply)
      })
      .catch((e) => respond(message.requestId, false, null, e?.message || String(e)))
    return
  }
  if (method === 'setConfig') {
    applyHostConfig(message.params || {})
    respond(message.requestId, true, {
      ok: true,
      config,
      lastPollAt,
      lastPollError,
      devices: lastDevices,
    })
    return
  }
  if (method === 'test') {
    // 预览卡：拿最近一次检测里的第一台有电设备，电量按 15% 展示（warning 档），dedupeKey 带时间戳避免被去重吞掉。
    const device = (lastDevices.find((d) => d && d.battery != null) || { id: 'demo', name: '示例耳机' })
    send({
      v: 1,
      op: 'publish',
      event: {
        eventType: 'device-battery.low',
        kind: 'device-battery',
        title: `${device.name} 电量不足 15%`,
        body: '这是一张测试提醒卡，正式提醒长这样',
        level: 'warning',
        dedupeKey: `device-battery:test:${Date.now()}`,
        payload: { deviceId: device.id, deviceName: device.name, kind: (config.deviceKinds && config.deviceKinds[device.id]) || device.kind || deviceKindOf(device.name), battery: 15, bucket: 'low', preview: true },
      },
    })
    respond(message.requestId, true, { ok: true })
    return
  }
  if (method === 'status') {
    respond(message.requestId, true, {
      ok: true,
      config,
      lastPollAt,
      lastPollError,
      devices: lastDevices,
    })
    return
  }
  respond(message.requestId, false, null, `未知方法：${method}`)
}

function shutdown() {
  shutdownRequested = true
  if (pollTimer) clearTimeout(pollTimer)
  pollTimer = null
  for (const [, child] of watchers) {
    try {
      child.kill()
    } catch {
      /* already gone */
    }
  }
  watchers.clear()
  saveState()
  log('graceful shutdown', { notified: Object.keys(notified).length })
  process.exit(0)
}

readline
  .createInterface({ input: process.stdin })
  .on('line', (line) => {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message.op === 'shutdown') {
      shutdown()
      return
    }
    if (message.op === 'config' && message.config && typeof message.config === 'object') {
      applyHostConfig(message.config)
      return
    }
    if (message.op === 'response') {
      handleHostResponse(message)
      return
    }
    if (message.op === 'resolved') {
      // 用户手动关卡后宿主回执：清掉追踪，避免之后对已关闭的卡发 resolve。
      const eventId = message.eventId
      if (eventId) {
        for (const [deviceId, list] of Object.entries(cards)) {
          const next = list.filter((item) => item.eventId !== eventId)
          if (next.length !== list.length) {
            if (next.length) cards[deviceId] = next
            else {
              delete cards[deviceId]
              stopWatcher(deviceId)
            }
            saveState()
            schedulePoll()
          }
        }
      }
      return
    }
    if (message.requestId && message.method) {
      handleRequest(message)
    }
  })

log('ready', { platform: process.platform })
loadState()
setTimeout(() => {
  void pollOnce().then(() => schedulePoll())
}, FIRST_POLL_DELAY_MS)
