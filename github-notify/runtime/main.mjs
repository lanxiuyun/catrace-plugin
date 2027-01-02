import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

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

const pluginId = process.env.CATRACE_PLUGIN_ID || 'github-notify'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const STATE_PATH = path.join(__dirname, 'state.json')
const API_URL = 'https://api.github.com/notifications?all=false&participating=false'
const MAX_SEEN = 500
/** After this many consecutive 304s, force a full body fetch once. */
const FORCE_FULL_AFTER_304 = 6

const DEFAULT_CONFIG = {
  token: '',
  pollIntervalSec: 60,
  cardDurationSec: 10,
  onlyWhenActive: true,
  enabled: true,
}

/** @type {typeof DEFAULT_CONFIG} */
let config = { ...DEFAULT_CONFIG }

/**
 * Seen map: notificationId -> last published updated_at (ISO).
 * Same thread with newer updated_at = new activity → publish again.
 * @type {Map<string, string>}
 */
let seenMap = new Map()
/** @type {string | null} */
let lastModified = null
/** @type {string | null} */
let etag = null
let seeded = false
let lastPollAt = 0
let lastPollError = ''
let lastPollStatus = 0
let lastPublishAt = 0
let publishCount = 0
let consecutive304 = 0
let pollInFlight = null
let timer = null
let hostActivityActive = null
let hostActivityAt = 0
let activityOp = 'activity.get_now'

const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`)
const log = (message, data, level = 'info') =>
  send({ v: 1, op: 'log', level, message, data })

/** Activity heartbeat + storage pulse (migrated from background.mjs). */
const ACTIVITY_POLL_MS = 5_000
const PULSE_KEY = 'activity_pulse'

/**
 * Pending host-RPC calls (activity.get / storage.set / shell.open_url),
 * keyed by requestId. Responses arrive as op:"response" on stdin.
 * @type {Map<string, { resolve: (v: any) => void, reject: (e: Error) => void, timer: ReturnType<typeof setTimeout> }>}
 */
const pendingHostCalls = new Map()
let hostCallSeq = 0

function respond(requestId, ok, result, error) {
  const message = { v: 1, op: 'response', requestId, ok }
  if (ok) message.result = result ?? null
  else message.error = error || 'request failed'
  send(message)
}

/** Call a host-side capability op and await its op:"response" (2.5s timeout). */
function callHost(op, extra = {}) {
  const requestId = `${pluginId}-host-${++hostCallSeq}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingHostCalls.delete(requestId)
      reject(new Error(`host ${op} timeout`))
    }, 2500)
    pendingHostCalls.set(requestId, { resolve, reject, timer })
    send({ v: 1, op, requestId, ...extra })
  })
}

function handleHostResponse(message) {
  const requestId = message.requestId
  const pending = requestId && pendingHostCalls.get(requestId)
  if (!pending) return
  pendingHostCalls.delete(requestId)
  clearTimeout(pending.timer)
  if (message.ok) pending.resolve(message.result)
  else pending.reject(new Error(message.error || 'host request failed'))
}

function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function normalizeConfig(input = {}) {
  const next = {
    token: typeof input.token === 'string' ? input.token.trim() : config.token,
    pollIntervalSec: clampInt(input.pollIntervalSec, 1, 3600, config.pollIntervalSec),
    cardDurationSec: clampInt(input.cardDurationSec, 0, 600, config.cardDurationSec),
    onlyWhenActive: input.onlyWhenActive !== false,
    enabled: input.enabled !== false,
  }
  if (typeof input.activityActive === 'boolean') {
    hostActivityActive = input.activityActive
    hostActivityAt = Date.now()
  }
  return next
}

function loadState() {
  try {
    if (!fs.existsSync(STATE_PATH)) return
    const raw = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'))
    seenMap = new Map()
    // New format: { seen: { id: updatedAt } }
    if (raw.seen && typeof raw.seen === 'object' && !Array.isArray(raw.seen)) {
      for (const [id, updatedAt] of Object.entries(raw.seen)) {
        if (id) seenMap.set(String(id), String(updatedAt || ''))
      }
    } else if (Array.isArray(raw.seenIds)) {
      // Legacy: id-only → treat as seen with empty stamp (won't re-fire until updated_at changes... 
      // empty means any real updated_at is "newer" → would re-fire all. Use '*' sentinel = fully seen once.
      for (const id of raw.seenIds) {
        if (id) seenMap.set(String(id), '*')
      }
    }
    if (typeof raw.lastModified === 'string') lastModified = raw.lastModified
    if (typeof raw.etag === 'string') etag = raw.etag
    if (raw.seeded === true) seeded = true
  } catch (error) {
    log(
      'load state failed',
      { error: error instanceof Error ? error.message : String(error) },
      'warn',
    )
  }
}

function saveState() {
  try {
    // Cap map size
    if (seenMap.size > MAX_SEEN) {
      const entries = [...seenMap.entries()].slice(-MAX_SEEN)
      seenMap = new Map(entries)
    }
    const seen = {}
    for (const [id, updatedAt] of seenMap) seen[id] = updatedAt
    fs.writeFileSync(
      STATE_PATH,
      JSON.stringify({
        seen,
        lastModified,
        etag,
        seeded,
        savedAt: new Date().toISOString(),
      }),
      'utf8',
    )
  } catch (error) {
    log(
      'save state failed',
      { error: error instanceof Error ? error.message : String(error) },
      'warn',
    )
  }
}

function itemUpdatedAt(item) {
  return String(item?.updated_at || item?.updatedAt || '')
}

/** True if we should treat this notification as new activity. */
function isFresh(item) {
  const id = String(item?.id || '')
  if (!id) return false
  const updatedAt = itemUpdatedAt(item)
  const prev = seenMap.get(id)
  if (prev == null) return true
  if (prev === '*') return false
  if (!updatedAt) return false
  return updatedAt !== prev
}

function markSeen(item) {
  const id = String(item?.id || '')
  if (!id) return
  seenMap.set(id, itemUpdatedAt(item) || '*')
}

function subjectTypeLabel(type) {
  const t = String(type || '').toLowerCase()
  if (t === 'pullrequest') return 'PR'
  if (t === 'issue') return 'Issue'
  if (t === 'commit') return 'Commit'
  if (t === 'release') return 'Release'
  if (t === 'discussion') return 'Discussion'
  if (t === 'checksuite' || t === 'checkrun') return 'Check'
  if (t === 'repositoryinvitation') return 'Invite'
  if (t === 'repositoryvulnerabilityalert') return 'Security'
  return type ? String(type) : 'Notice'
}

function reasonLabel(reason) {
  const map = {
    assign: '被指派',
    author: '你创建的',
    comment: '新评论',
    ci_activity: 'CI',
    invitation: '邀请',
    manual: '已订阅',
    mention: '提到你',
    review_requested: '请求评审',
    security_alert: '安全告警',
    state_change: '状态变更',
    subscribed: '订阅',
    team_mention: '团队提及',
  }
  return map[String(reason || '')] || reason || ''
}

function htmlUrlFrom(item) {
  const subject = item.subject || {}
  const latest = subject.latest_comment_url || subject.url || ''
  if (typeof item.repository?.html_url === 'string' && !latest) {
    return item.repository.html_url
  }
  if (typeof latest === 'string' && latest.includes('api.github.com/repos/')) {
    return latest
      .replace('https://api.github.com/repos/', 'https://github.com/')
      .replace(/\/pulls\//, '/pull/')
      .replace(/\/comments\/\d+$/, '')
  }
  if (typeof subject.url === 'string' && subject.url.includes('api.github.com/repos/')) {
    return subject.url
      .replace('https://api.github.com/repos/', 'https://github.com/')
      .replace(/\/pulls\//, '/pull/')
  }
  return item.repository?.html_url || 'https://github.com/notifications'
}

function authHeaders() {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${config.token}`,
    'User-Agent': 'catrace-github-notify',
    'X-GitHub-Api-Version': '2022-11-28',
  }
}

/** Strip markdown-ish noise for toast body. */
function dropDownloadSections(s) {
  return String(s).replace(
    /^#{1,6}[^\n]*(下载|download)[^\n]*\n(?:(?!^#{1,6}\s)[\s\S])*/gim,
    '',
  )
}

function flattenMarkdownTables(s) {
  const lines = String(s).split('\n')
  const out = []
  let headers = null
  for (const line of lines) {
    if (!/^\s*\|/.test(line)) {
      headers = null
      out.push(line)
      continue
    }
    const cells = line.split('|').map((c) => c.trim()).filter((c) => c.length > 0)
    if (cells.length && cells.every((c) => /^:?-+:?$/.test(c))) continue
    if (!headers) {
      headers = cells
      continue
    }
    if (headers.length >= 2 && cells.length >= 2) out.push(`· ${cells[0]}：${cells[1]}`)
    else out.push(`· ${cells.join(' · ')}`)
  }
  return out.join('\n')
}

function pickReleaseBody(raw) {
  const full = String(raw || '')
  const withoutDl = dropDownloadSections(full).trim()
  return withoutDl.length >= 12 ? withoutDl : full
}

function plainSnippet(raw, maxLen = 180) {
  let s = String(raw || '')
  s = s.replace(/<!--[\s\S]*?-->/g, '')
  s = s.replace(/```[\s\S]*?```/g, '[代码]')
  s = s.replace(/!\[[^\]]*\]\([^)]+\)/g, '')
  s = s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
  s = flattenMarkdownTables(s)
  s = s.replace(/\*\*([^*]+)\*\*/g, '$1')
  s = s.replace(/__([^_]+)__/g, '$1')
  s = s.replace(/^#{1,6}\s+/gm, '')
  s = s.replace(/^>\s?/gm, '')
  s = s.replace(/^[-*+]\s+/gm, '· ')
  s = s.replace(/`([^`]+)`/g, '$1')
  s = s.replace(/<[^>]+>/g, '')
  s = s.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n')
  s = s.replace(/[ \t]+\n/g, '\n').trim()
  if (!s) return ''
  if (s.length <= maxLen) return s
  return `${s.slice(0, maxLen - 1).trimEnd()}…`
}

/**
 * Notifications API has no body. Pull subject / latest_comment for snippet.
 * Prefer latest_comment_url (what triggered the ping), else subject.url.
 */
async function fetchBodySnippet(item) {
  const subject = item.subject || {}
  const urls = []
  // Release 正文在 subject.url；latest_comment 往往只有短标题。
  if (subject.type === 'Release') {
    if (subject.url) urls.push(subject.url)
    if (subject.latest_comment_url) urls.push(subject.latest_comment_url)
  } else {
    if (subject.latest_comment_url) urls.push(subject.latest_comment_url)
    if (subject.url) urls.push(subject.url)
  }

  for (const url of urls) {
    if (typeof url !== 'string' || !url.startsWith('https://api.github.com/')) continue
    try {
      const ctrl = new AbortController()
      const t = setTimeout(() => ctrl.abort(), 4000)
      const res = await fetch(url, { headers: authHeaders(), signal: ctrl.signal })
      clearTimeout(t)
      if (!res.ok) continue
      const data = await res.json()
      let raw =
        data.body ||
        data.commit?.message ||
        data.message ||
        data.pull_request?.body ||
        ''
      if (subject.type === 'Release') raw = pickReleaseBody(raw)
      const maxLen = subject.type === 'Release' ? 1200 : 480
      const snippet = plainSnippet(raw, maxLen)
      if (snippet) {
        return {
          snippet,
          author: data.user?.login || data.author?.login || data.actor?.login || '',
          html_url: data.html_url || '',
          headline: data.tag_name || data.name || '',
        }
      }
    } catch {
      /* try next url */
    }
  }
  return { snippet: '', author: '', html_url: '', headline: '' }
}

async function toEvent(item) {
  const repo = item.repository?.full_name || item.repository?.name || 'GitHub'
  const subject = item.subject || {}
  const typeLabel = subjectTypeLabel(subject.type)
  const reason = reasonLabel(item.reason)
  let htmlUrl = htmlUrlFrom(item)
  const updatedAt = itemUpdatedAt(item) || new Date().toISOString()
  const cardSec = clampInt(config.cardDurationSec, 0, 600, 10)
  const sticky = cardSec <= 0

  const detail = await fetchBodySnippet(item)
  if (detail.html_url) htmlUrl = detail.html_url
  const title =
    (subject.type === 'Release' && detail.headline) || subject.title || 'GitHub 通知'

  let body = title
  if (detail.snippet) {
    const who = detail.author ? `${detail.author}: ` : ''
    body = `${title}\n${who}${detail.snippet}`
  }

  return {
    eventType: 'github-notify.notification',
    kind: 'github-notify',
    title: `${typeLabel} · ${repo}`,
    body,
    level: 'info',
    sticky,
    actions: [
      { id: 'open', label: '打开' },
      { id: 'dismiss', label: sticky ? '知道了' : '关闭' },
    ],
    payload: {
      notification_id: String(item.id || ''),
      repo,
      subject_type: subject.type || '',
      subject_title: title,
      body_snippet: detail.snippet || '',
      body_author: detail.author || '',
      reason: item.reason || '',
      reason_label: reason,
      html_url: htmlUrl,
      updated_at: updatedAt,
      unread: item.unread !== false,
      auto_hide_ms: sticky ? 0 : cardSec * 1000,
      card_duration_sec: cardSec,
    },
    dedupeKey: `github-notify:${item.id}:${updatedAt}`,
  }
}

async function publishItem(item) {
  const event = await toEvent(item)
  send({ v: 1, op: 'publish', event })
  lastPublishAt = Date.now()
  publishCount += 1
}

function mayPublishNow() {
  if (config.onlyWhenActive === false) return true
  if (hostActivityActive != null && Date.now() - hostActivityAt < 90_000) {
    return hostActivityActive === true
  }
  // No heartbeat → allow (don't silently drop)
  return true
}

/** Heartbeat tick: host activity snapshot → memory gate + storage pulse. */
async function tickActivity() {
  let active = false
  try {
    let snapshot
    try {
      snapshot = await callHost(activityOp)
    } catch (error) {
      if (activityOp !== 'activity.get_now') throw error
      // 旧宿主不认识 activity.get_now：退回分钟级兼容 op，本进程内不再探测
      activityOp = 'activity.get'
      log('activity.get_now unavailable, falling back to activity.get', { error: String(error) }, 'warn')
      snapshot = await callHost(activityOp)
    }
    active = !!(snapshot && snapshot.active)
  } catch (error) {
    // fail-open: host without activity RPC (older host) behaves like before
    log('activity read failed', { error: String(error) }, 'warn')
    return
  }
  hostActivityActive = active
  hostActivityAt = Date.now()
  try {
    await callHost('storage.set', {
      key: PULSE_KEY,
      value: { active, at: Date.now() },
    })
  } catch {
    /* storage pulse is best-effort */
  }
}

let activityTimer = null

function scheduleActivity() {
  if (activityTimer) clearInterval(activityTimer)
  activityTimer = setInterval(() => {
    tickActivity().catch(() => {})
  }, ACTIVITY_POLL_MS)
  activityTimer.unref?.()
}

/** Toast action dispatch (migrated from background.mjs). */
function handleResolved(message) {
  log('toast resolved by host', {
    eventId: message.eventId,
    actionId: message.actionId,
    resolutionKind: message.resolutionKind,
  })
  if (message.kind !== 'github-notify') return
  if (message.actionId !== 'open') return
  const payload = message.payload && typeof message.payload === 'object' ? message.payload : {}
  const url = payload.html_url || payload.htmlUrl || ''
  if (!url) return
  callHost('shell.open_url', { url }).catch((error) => {
    log('open_url failed', { error: String(error), url }, 'warn')
  })
}

function statusPayload() {
  return {
    pluginId,
    pid: process.pid,
    seeded,
    enabled: config.enabled !== false,
    hasToken: Boolean(config.token),
    pollIntervalSec: config.pollIntervalSec,
    cardDurationSec: config.cardDurationSec,
    onlyWhenActive: config.onlyWhenActive !== false,
    seenCount: seenMap.size,
    lastPollAt,
    lastPollStatus,
    lastPollError: lastPollError || null,
    lastPublishAt,
    publishCount,
    consecutive304,
    hostActivityActive,
    hostActivityAgeMs: hostActivityAt ? Date.now() - hostActivityAt : null,
    lastModified,
    etag,
  }
}

/**
 * @param {{ forceFull?: boolean }} [opts]
 */
async function fetchNotifications({ forceFull = false } = {}) {
  if (!config.token) {
    lastPollError = 'missing token'
    lastPollStatus = 0
    return { status: 0, items: [], notModified: false, skipped: true }
  }

  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${config.token}`,
    'User-Agent': 'catrace-github-notify',
    'X-GitHub-Api-Version': '2022-11-28',
  }

  const useConditional =
    !forceFull && consecutive304 < FORCE_FULL_AFTER_304 && (lastModified || etag)

  if (useConditional) {
    if (lastModified) headers['If-Modified-Since'] = lastModified
    if (etag) headers['If-None-Match'] = etag
  }

  const res = await fetch(API_URL, { headers })
  lastPollStatus = res.status
  lastPollAt = Date.now()

  if (res.status === 304) {
    consecutive304 += 1
    lastPollError = ''
    // After many 304s, next poll will forceFull via FORCE_FULL_AFTER_304
    return { status: 304, items: [], notModified: true, skipped: false }
  }

  consecutive304 = 0

  if (res.status === 401 || res.status === 403) {
    const text = await res.text().catch(() => '')
    lastPollError = `HTTP ${res.status}${text ? `: ${text.slice(0, 120)}` : ''}`
    throw new Error(lastPollError)
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    lastPollError = `HTTP ${res.status}${text ? `: ${text.slice(0, 120)}` : ''}`
    throw new Error(lastPollError)
  }

  const lm = res.headers.get('last-modified')
  const tag = res.headers.get('etag')
  if (lm) lastModified = lm
  if (tag) etag = tag

  const data = await res.json()
  lastPollError = ''
  return {
    status: res.status,
    items: Array.isArray(data) ? data : [],
    notModified: false,
    skipped: false,
  }
}

/**
 * @param {{ forceSeed?: boolean, forceFull?: boolean }} [opts]
 */
async function pollOnce({ forceSeed = false, forceFull = false } = {}) {
  if (pollInFlight) return pollInFlight
  pollInFlight = (async () => {
    try {
      if (config.enabled === false) {
        return { ok: true, skipped: true, reason: 'disabled', newCount: 0 }
      }

      // Manual pull or too many 304s → skip conditional headers
      const doFull = forceFull || consecutive304 >= FORCE_FULL_AFTER_304
      if (doFull && consecutive304 >= FORCE_FULL_AFTER_304) {
        log('force full fetch after consecutive 304', { consecutive304 })
      }

      const result = await fetchNotifications({ forceFull: doFull })
      if (result.skipped) {
        return { ok: true, skipped: true, reason: 'no-token', newCount: 0 }
      }
      if (result.notModified) {
        return { ok: true, notModified: true, newCount: 0, consecutive304 }
      }

      // Manual re-baseline (settings button): silently mark everything seen, no toast.
      if (forceSeed) {
        for (const item of result.items) markSeen(item)
        seeded = true
        saveState()
        log('baseline reseeded', { count: result.items.length })
        return { ok: true, seeded: true, newCount: 0, fetched: result.items.length }
      }

      // Catch-up publish: every notification whose id is not in the locally
      // saved seen map gets pushed (including on startup) — saved ids persist
      // so already-notified ones are never re-pushed.
      const fresh = result.items.filter((item) => isFresh(item))
      if (!fresh.length) {
        seeded = true
        saveState()
        return { ok: true, newCount: 0, fetched: result.items.length }
      }

      if (!mayPublishNow()) {
        // Do NOT mark seen — keep for next active poll
        log('new notifications held (inactive)', {
          count: fresh.length,
          titles: fresh.slice(0, 5).map((i) => i.subject?.title || i.id),
        })
        return { ok: true, newCount: 0, held: fresh.length, fetched: result.items.length }
      }

      for (const item of fresh) {
        await publishItem(item)
        markSeen(item)
      }
      seeded = true
      saveState()
      log('published notifications', {
        count: fresh.length,
        titles: fresh.slice(0, 5).map((i) => i.subject?.title || i.id),
      })
      return { ok: true, newCount: fresh.length, fetched: result.items.length }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      log('poll failed', { error: message }, /401|403|missing token/i.test(message) ? 'warn' : 'error')
      return { ok: false, error: message }
    } finally {
      pollInFlight = null
    }
  })()
  return pollInFlight
}

function schedule() {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  if (config.enabled === false) return
  const ms = clampInt(config.pollIntervalSec, 1, 3600, 60) * 1000
  timer = setInterval(() => {
    pollOnce().catch(() => {})
  }, ms)
  timer.unref?.()
}

function applyHostConfig(input) {
  const hadToken = Boolean(config.token)
  config = normalizeConfig(input || {})
  log('config applied', {
    hasToken: Boolean(config.token),
    pollIntervalSec: config.pollIntervalSec,
    cardDurationSec: config.cardDurationSec,
    onlyWhenActive: config.onlyWhenActive,
    enabled: config.enabled,
    activityActive: hostActivityActive,
  })
  schedule()
  // Startup: the moment a token arrives, run an immediate full fetch so the
  // every-startup catch-up push happens without waiting for the first tick.
  if (!hadToken && config.token && config.enabled !== false) {
    log('token received, immediate full poll', {})
    pollOnce({ forceFull: true }).catch(() => {})
  }
}

function handleRequest(message) {
  const requestId = message.requestId || message.id
  if (!requestId) return
  const method = String(message.method || '')
  const params = message.params && typeof message.params === 'object' ? message.params : {}

  try {
    switch (method) {
      case 'getStatus':
        respond(requestId, true, statusPayload())
        break
      case 'setConfig':
        applyHostConfig(params)
        respond(requestId, true, statusPayload())
        break
      case 'setActivity': {
        if (typeof params.active === 'boolean') {
          hostActivityActive = params.active
          hostActivityAt = Date.now()
        }
        respond(requestId, true, { active: hostActivityActive, at: hostActivityAt })
        break
      }
      case 'pollNow':
        // Always full body on manual pull so 304 cannot hide new items
        pollOnce({ forceSeed: params.forceSeed === true, forceFull: true })
          .then((result) => respond(requestId, true, { ...statusPayload(), ...result }))
          .catch((error) =>
            respond(requestId, false, null, error instanceof Error ? error.message : String(error)),
          )
        break
      case 'resetSeen':
        seenMap = new Map()
        seeded = false
        lastModified = null
        etag = null
        consecutive304 = 0
        saveState()
        respond(requestId, true, statusPayload())
        break
      default:
        respond(requestId, false, null, `unknown method: ${method}`)
    }
  } catch (error) {
    respond(requestId, false, null, error instanceof Error ? error.message : String(error))
  }
}

function shutdown() {
  log('graceful shutdown', { seen: seenMap.size, publishCount })
  if (timer) clearInterval(timer)
  saveState()
  process.exit(0)
}

loadState()
send({ v: 1, op: 'ready' })
log('github-notify sidecar ready', {
  pluginId,
  pid: process.pid,
  protocol: process.env.CATRACE_PROTOCOL_VERSION,
  seenCount: seenMap.size,
  seeded,
})

setTimeout(() => {
  pollOnce({ forceFull: true }).catch(() => {})
  schedule()
}, 800).unref?.()

// Activity heartbeat (replaces background.mjs WebView poller)
tickActivity().catch(() => {})
scheduleActivity()

readline.createInterface({ input: process.stdin }).on('line', (line) => {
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

  if (message.op === 'request') {
    handleRequest(message)
    return
  }

  if (message.op === 'response') {
    handleHostResponse(message)
    return
  }

  if (message.op === 'resolved') {
    handleResolved(message)
  }
})
