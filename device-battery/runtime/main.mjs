import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { DEFAULT_CONFIG, normalizeConfig, decideNotify, selectableDevices } from './logic.mjs'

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
const QUERY_TIMEOUT_MS = 90_000
const FIRST_POLL_DELAY_MS = 8_000

let config = { ...DEFAULT_CONFIG }
/** deviceId -> last notified bucket ('low' | 'critical'); latch cleared on recharge. */
let notified = {}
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
  } catch (e) {
    log(`state.json 读取失败，按无状态处理：${e?.message || e}`, null, 'warn')
  }
}

function saveState() {
  try {
    fs.writeFileSync(STATE_PATH, JSON.stringify({ notified }, null, 2), 'utf8')
  } catch (e) {
    log(`state.json 写入失败：${e?.message || e}`, null, 'warn')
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

/** Spawn the PowerShell probe and read its UTF-8 JSON result file. */
function queryWindowsDevices() {
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: true, devices: [], unsupported: true })
  }
  const outFile = path.join(
    os.tmpdir(),
    `catrace-device-battery-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e6)}.json`,
  )
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      QUERY_SCRIPT,
      '-OutFile',
      outFile,
    ])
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
    const reply = await queryWindowsDevices()
    lastPollAt = Date.now()
    lastPollError = ''
    lastDevices = reply.devices
    if (reply.unsupported) return

    let dirty = false
    for (const device of selectableDevices(reply.devices, config)) {
      const level = Number(device.battery)
      if (!Number.isFinite(level) || level < 0 || level > 100) continue
      // 充电中的设备不打扰，也不动闩：拔线后若仍在低档会正常提醒。
      if (device.charging === true) continue
      const decision = decideNotify(level, notified[device.id], config)
      if (decision.notify) {
        notified[device.id] = decision.bucket
        dirty = true
        const critical = decision.bucket === 'critical'
        send({
          v: 1,
          op: 'publish',
          event: {
            eventType: 'device-battery.low',
            kind: 'device-battery',
            title: `${device.name} 电量不足 ${level}%`,
            body: critical ? '电量严重不足，请尽快充电' : '电量偏低，记得充电',
            level: critical ? 'error' : 'warning',
            dedupeKey: `device-battery:low:${device.id}:${decision.bucket}`,
            payload: { deviceId: device.id, battery: level, bucket: decision.bucket },
          },
        })
      } else if (decision.clearLatch) {
        delete notified[device.id]
        dirty = true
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

function schedulePoll() {
  if (pollTimer) clearTimeout(pollTimer)
  if (shutdownRequested) return
  if (process.platform !== 'win32') return
  const ms = config.intervalMinutes * 60_000
  pollTimer = setTimeout(() => {
    pollTimer = null
    void pollOnce().then(() => schedulePoll())
  }, ms)
  if (pollTimer.unref) pollTimer.unref()
}

function handleRequest(message) {
  const method = message.method
  if (method === 'query') {
    queryWindowsDevices()
      .then((reply) => {
        if (reply.ok) lastDevices = reply.devices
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
        payload: { deviceId: device.id, battery: 15, bucket: 'low', preview: true },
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
    if (message.requestId && message.method) {
      handleRequest(message)
    }
  })

log('ready', { platform: process.platform })
loadState()
setTimeout(() => {
  void pollOnce().then(() => schedulePoll())
}, FIRST_POLL_DELAY_MS)
