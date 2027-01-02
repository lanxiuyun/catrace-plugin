/** Timer plugin background — minute-tick scheduler via injected `plugin` facade. */
if (!plugin || !plugin.config || !plugin.storage || !plugin.events || !plugin.activity || !plugin.log) {
  throw new Error('Catrace plugin API missing (plugin facade)')
}

const MAX_RULES = 20
const MAX_DAILY_TIMES = 8
const MAX_DAILY_KEYS = 64
const MIN_INTERVAL = 1
const MAX_INTERVAL = 24 * 60
const MIN_CARD_SEC = 3
const MAX_CARD_SEC = 600
const DEFAULT_CARD_SEC = 8
const RUNTIME_KEY = 'runtime'

const SNOOZE_MINUTES = [1, 5, 10, 15, 30]

function nowTs() {
  return Math.floor(Date.now() / 1000)
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

function localDateParts(d = new Date()) {
  return {
    date: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`,
    hhmm: `${pad2(d.getHours())}:${pad2(d.getMinutes())}`,
  }
}

function normalizeHhmm(s) {
  const m = String(s || '')
    .trim()
    .match(/^(\d{1,2}):(\d{1,2})$/)
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (!Number.isFinite(h) || !Number.isFinite(min) || h > 23 || min > 59) return null
  return `${pad2(h)}:${pad2(min)}`
}

function normalizeDailyTimes(times) {
  const out = []
  for (const t of times || []) {
    const norm = normalizeHhmm(t)
    if (norm && !out.includes(norm)) out.push(norm)
    if (out.length >= MAX_DAILY_TIMES) break
  }
  out.sort()
  return out
}

function isValidHexColor(s) {
  if (typeof s !== 'string') return false
  return /^#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{3})$/.test(s.trim())
}

function normalizeAccentColor(s) {
  const v = String(s || '').trim().toLowerCase()
  return isValidHexColor(v) ? v : ''
}

const BUILTIN_EYE_ID = '__builtin_eye__'

function builtinEyeRule() {
  return {
    id: BUILTIN_EYE_ID,
    enabled: true,
    title: '护眼提醒',
    body: '远眺一下，放松眼睛。',
    mode: 'interval',
    interval_minutes: 20,
    reset_on_rest: true,
    sticky: false,
    card_duration_sec: 25,
    daily_times: [],
    last_fired_at: null,
    last_daily_keys: [],
    builtin: 'eye',
    accent_color: '',
    sound_enabled: false,
    sound_path: '',
    sound_volume: 0.8,
  }
}

function ensureBuiltinEyeRule(settings) {
  if (!Array.isArray(settings.rules)) settings.rules = []
  if (settings.rules.some((r) => r.builtin === 'eye' || r.id === BUILTIN_EYE_ID)) {
    const eye = settings.rules.find((r) => r.id === BUILTIN_EYE_ID)
    if (eye) Object.assign(eye, { builtin: 'eye', mode: 'interval', reset_on_rest: true })
    return
  }
  settings.rules.unshift(builtinEyeRule())
}

function sanitizeSettings(raw) {
  const s = {
    enabled: raw && raw.enabled !== false,
    rules: Array.isArray(raw && raw.rules) ? raw.rules.slice(0, MAX_RULES) : [],
  }
  s.rules = s.rules.map((r) => {
    const id = (r && r.id && String(r.id).trim()) || cryptoRandomId()
    let keys = Array.isArray(r.last_daily_keys) ? [...r.last_daily_keys] : []
    if (keys.length > MAX_DAILY_KEYS) keys = keys.slice(keys.length - MAX_DAILY_KEYS)
    return {
      id,
      enabled: r.enabled !== false,
      title: (r && r.title) || '',
      body: (r && r.body) || '',
      mode: ['fixed', 'daily', 'once'].includes(r.mode) ? r.mode : 'interval',
      started_at: Number(r.started_at) || 0,
      once_at: Number(r.once_at) || 0,
      weekdays_only: !!r.weekdays_only,
      start_time: normalizeHhmm(r.start_time),
      end_time: normalizeHhmm(r.end_time),
      wait_active: !!r.wait_active,
      interval_minutes: clamp(
        Number(r && r.interval_minutes) || 60,
        MIN_INTERVAL,
        MAX_INTERVAL,
      ),
      reset_on_rest: !!r.reset_on_rest,
      sticky: !!(r && r.sticky),
      card_duration_sec: clamp(
        Number(r && r.card_duration_sec) || DEFAULT_CARD_SEC,
        MIN_CARD_SEC,
        MAX_CARD_SEC,
      ),
      daily_times: normalizeDailyTimes((r && r.daily_times) || []),
      last_fired_at: r && r.last_fired_at != null ? Number(r.last_fired_at) : null,
      last_daily_keys: keys,
      builtin: (r && r.builtin) || null,
      accent_color: normalizeAccentColor(r && r.accent_color),
      sound_enabled: !!(r && r.sound_enabled),
      sound_path: (r && r.sound_path) || '',
      sound_volume: clamp(Number(r.sound_volume ?? 0.8), 0, 1),
    }
  })
  ensureBuiltinEyeRule(s)
  return s
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n))
}

function cryptoRandomId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return `rule_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`
}

function todayKey(date, hhmm) {
  return `${date}T${hhmm}`
}

function pruneDailyKeys(keys, keepPrefix) {
  const today = keys.filter((k) => k.startsWith(keepPrefix))
  let others = keys.filter((k) => !k.startsWith(keepPrefix))
  if (today.length >= MAX_DAILY_KEYS) {
    return today.slice(today.length - MAX_DAILY_KEYS)
  }
  const budget = MAX_DAILY_KEYS - today.length
  if (others.length > budget) others = others.slice(others.length - budget)
  return others.concat(today)
}

function isZh(locale) {
  return String(locale || '').toLowerCase().startsWith('zh')
}

function defaultTitle(locale) {
  return isZh(locale) ? '定时提醒' : 'Timed Reminder'
}

function defaultBody(locale) {
  return isZh(locale) ? '该处理这件事了。' : "It's time for this reminder."
}

function reminderActions(locale) {
  const chinese = isZh(locale)
  return [
    ...SNOOZE_MINUTES.map(minutes => ({ id: `snooze_${minutes}`, label: chinese ? `${minutes} 分钟后` : `In ${minutes} min` })),
    { id: 'ack', label: chinese ? '知道了' : 'Got it' },
    { id: 'dismiss', label: chinese ? '忽略' : 'Dismiss' },
  ]
}

function ruleTitle(rule, locale) {
  const t = (rule.title || '').trim()
  return t || defaultTitle(locale)
}

function ruleBody(rule, locale) {
  const b = (rule.body || '').trim()
  return b || defaultBody(locale)
}

async function loadConfig() {
  const raw = await plugin.config.get()
  return sanitizeSettings(raw || { enabled: true, rules: [] })
}

async function loadRuntime() {
  const raw = await plugin.storage.get(RUNTIME_KEY)
  return raw && typeof raw === 'object' ? raw : {}
}

function allowed(rule, date) {
  if (rule.mode === 'once') return true
  const { hhmm } = localDateParts(date)
  const { start_time: start, end_time: end } = rule
  let day = date.getDay()
  if (start && end) {
    if (start < end && (hhmm < start || hhmm >= end)) return false
    if (start > end && hhmm < start && hhmm >= end) return false
    if (start > end && hhmm < end) day = (day + 6) % 7
  }
  return !rule.weekdays_only || (day >= 1 && day <= 5)
}

function nextOpening(rule, from) {
  const date = new Date(from * 1000)
  if (allowed(rule, date)) return from
  const [hour, minute] = (rule.start_time || '00:00').split(':').map(Number)
  date.setHours(hour, minute, 0, 0)
  for (let days = 0; days <= 7; days++, date.setDate(date.getDate() + 1)) {
    if (date.getTime() / 1000 > from && allowed(rule, date)) return date.getTime() / 1000
  }
  return null
}

function nextDaily(rule, state, from) {
  const date = new Date(from * 1000)
  for (let days = 0; days <= 7; days++, date.setDate(date.getDate() + 1)) {
    for (const time of rule.daily_times) {
      const [hour, minute] = time.split(':').map(Number)
      date.setHours(hour, minute, 0, 0)
      const stamp = date.getTime() / 1000
      if (stamp < from || !allowed(rule, date)) continue
      const parts = localDateParts(date)
      if (parts.hhmm === time && !state.last_daily_keys.includes(todayKey(parts.date, time))) return stamp
    }
  }
  return null
}

async function getLocale() {
  try {
    if (plugin.i18n && typeof plugin.i18n.getLocale === 'function') {
      const lang = String((await plugin.i18n.getLocale()) || '').trim()
      if (lang) return isZh(lang) ? 'zh-CN' : 'en-US'
    }
  } catch (e) {
    try {
      await plugin.log.warn('plugin.i18n.getLocale failed', { error: String(e) })
    } catch {
      /* ignore */
    }
  }
  return 'zh-CN'
}

async function publishDue(rule, silent = false) {
  const locale = await getLocale()
  const sticky = !!rule.sticky
  const cardSec = clamp(Number(rule.card_duration_sec) || DEFAULT_CARD_SEC, MIN_CARD_SEC, MAX_CARD_SEC)

  const event = await plugin.events.publish({
    eventType: 'reminder.timer.due',
    kind: 'timer',
    title: ruleTitle(rule, locale),
    body: ruleBody(rule, locale),
    level: 'info',
    sticky,
    actions: reminderActions(locale),
    payload: {
      rule_id: rule.id,
      mode: rule.mode,
      locale,
      sticky,
      auto_hide_ms: sticky ? 0 : cardSec * 1000,
      card_duration_sec: cardSec,
      accent_color: normalizeAccentColor(rule.accent_color),
    },
    dedupeKey: `reminder.timer.due:${rule.id}`,
  })
  if (!silent && rule.sound_enabled && rule.sound_volume > 0) {
    try {
      const pluginDir = await plugin.path.getPluginDir()
      const soundPath = (rule.sound_path || '').trim() || `${pluginDir}/assets/notify.wav`
      await plugin.audio.play(soundPath, { volume: rule.sound_volume })
    } catch (error) {
      await plugin.log.warn('timer audio play failed', { ruleId: rule.id, error: String(error) })
    }
  }
  return event.id
}

function initialState(rule, previous, now) {
  const start = rule.started_at || now
  return {
    mode: rule.mode, started_at: rule.started_at || 0,
    last_daily_keys: previous?.last_daily_keys || rule.last_daily_keys,
    last_fired_at: null, active_minutes: 0, cursor: start,
    next_at: rule.mode === 'fixed' ? nextOpening(rule, start + rule.interval_minutes * 60) : null,
  }
}

async function readActivity(rules, runtime, minute) {
  const intervals = rules.filter(rule => rule.mode === 'interval' && !runtime[rule.id].snooze_until && runtime[rule.id].status !== 'pending')
  if (!intervals.length && !rules.some(rule => rule.wait_active || rule.mode === 'interval')) return {}
  const first = Math.min(minute, ...intervals.map(rule => runtime[rule.id].cursor))
  const from = Math.max(minute - 30 * 86400, Math.min(first + 1, minute))
  // 活跃间隔按已结算活跃分钟累计（getMinute）；「回来后提醒」等此刻门控用 getNow。
  // 旧宿主没有新接口时退回 activity.get（分钟口径），保持可用。
  const minuteActivity = typeof plugin.activity.getMinute === 'function'
    ? plugin.activity.getMinute()
    : plugin.activity.get()
  const nowActivity = typeof plugin.activity.getNow === 'function'
    ? plugin.activity.getNow()
    : plugin.activity.get()
  const [snapshot, nowSnapshot, records, rest] = await Promise.allSettled([
    minuteActivity,
    nowActivity,
    plugin.activity.getRecords({ from, to: minute + 1 }),
    intervals.some(rule => rule.reset_on_rest) ? plugin.activity.getLastRealRest() : null,
  ])
  const last = records.value?.at(-1)
  const active = snapshot.value?.active || (last?.timestamp === minute && last.active)
  return {
    active,
    activeNow: nowSnapshot.status === 'fulfilled' ? !!(nowSnapshot.value && nowSnapshot.value.active) : !!active,
    rows: records.value, rest: rest.value, restFailed: rest.status === 'rejected',
  }
}

function isDue(rule, state, now, activity) {
  const minute = now - now % 60
  const date = new Date(now * 1000)
  const inside = allowed(rule, date)
  state.status = inside ? 'scheduled' : 'outside'
  if (state.snooze_until) {
    state.next_at = nextOpening(rule, Math.max(now, state.snooze_until))
    if (!inside || state.snooze_until > now) return false
    if ((rule.mode !== 'interval' && !rule.wait_active) || activity.activeNow) return true
    state.status = 'waiting'
    return false
  }
  if (rule.mode === 'once') {
    state.next_at = state.last_fired_at ? null : rule.once_at
    if (state.last_fired_at) state.status = 'done'
    return !!state.next_at && now >= state.next_at
  }
  if (rule.mode === 'fixed') {
    if (!inside && state.next_at <= now) state.next_at = nextOpening(rule, now)
    return inside && now >= state.next_at
  }
  if (rule.mode === 'daily') {
    const midnight = date.setHours(0, 0, 0, 0) / 1000
    const first = Math.max(midnight, rule.started_at || 0)
    if (!state.next_at || state.next_at < midnight) {
      const from = rule.wait_active && (state.next_at || rule.started_at) ? first - first % 60 : minute
      state.next_at = nextDaily(rule, state, from)
    }
    if (state.next_at < minute && (!rule.wait_active || !inside)) state.next_at = nextDaily(rule, state, minute)
    if (!inside || !state.next_at || state.next_at > now) return false
    if (!rule.wait_active || activity.activeNow) return true
    state.status = 'waiting'
    return false
  }

  state.next_at = inside ? null : nextOpening(rule, now)
  if (!activity.rows || (rule.reset_on_rest && activity.restFailed)) {
    state.status = 'unknown'
    return false
  }
  if (rule.reset_on_rest && activity.rest > state.cursor) {
    state.active_minutes = 0
    state.cursor = activity.rest
  }
  for (const row of activity.rows) {
    if (row.timestamp <= state.cursor) continue
    if (row.active && allowed(rule, new Date((row.timestamp - 1) * 1000))) state.active_minutes++
    state.cursor = row.timestamp
  }
  if (!inside) return false
  state.status = activity.active ? 'active' : 'idle'
  return activity.active && state.active_minutes >= rule.interval_minutes
}

function advance(rule, state, now) {
  state.last_fired_at = now
  state.snooze_until = null
  state.active_minutes = 0
  state.cursor = now
  state.next_at = null
  state.status = 'scheduled'
  if (rule.mode === 'fixed') state.next_at = nextOpening(rule, now + rule.interval_minutes * 60)
  if (rule.mode === 'once') state.status = 'done'
  if (rule.mode === 'daily') {
    const { date, hhmm } = localDateParts(new Date(now * 1000))
    const keys = rule.daily_times.filter(time => time <= hhmm).map(time => todayKey(date, time))
    state.last_daily_keys = pruneDailyKeys([...new Set([...state.last_daily_keys, ...keys])], date)
    state.next_at = nextDaily(rule, state, now + 1)
  }
}

const visibleSticky = new Set()
let firstTick = true

async function onMinuteTick() {
  const settings = await loadConfig()
  if (!settings.enabled) return
  const now = nowTs()
  const rules = settings.rules.filter(rule => rule.enabled)
  const previous = await loadRuntime()
  const before = JSON.stringify(previous)
  const runtime = { __history: previous.__history || [] }
  for (const rule of rules) {
    const old = previous[rule.id]
    runtime[rule.id] = old?.mode === rule.mode && old.started_at === (rule.started_at || 0)
      ? old : initialState(rule, old, now)
  }
  for (const [id, old] of Object.entries(previous)) {
    if (!old.open_id || runtime[id] === old) continue
    visibleSticky.delete(old.open_id)
    await plugin.events.close(old.open_id).catch(() => {})
    const entry = runtime.__history.find(item => item.id === old.open_id)
    if (entry) entry.result = 'unconfirmed'
  }
  const activity = await readActivity(rules, runtime, now - now % 60)
  for (const rule of rules) {
    const state = runtime[rule.id]
    try {
      if (state.open_id && state.sticky) {
        if (!visibleSticky.has(state.open_id) && allowed(rule, new Date())) {
          const entry = runtime.__history.find(item => item.id === state.open_id)
          state.open_id = await publishDue(rule, true)
          if (entry) entry.id = state.open_id
          visibleSticky.add(state.open_id)
          state.status = 'pending'
        }
        continue
      }
      if (firstTick && state.open_id) {
        const entry = runtime.__history.find(item => item.id === state.open_id)
        if (entry) entry.result = 'unconfirmed'
      }
      if (!isDue(rule, state, now, activity)) continue
      const id = await publishDue(rule)
      const previousEntry = runtime.__history.find(item => item.id === state.open_id)
      if (previousEntry) previousEntry.result = 'unconfirmed'
      advance(rule, state, now)
      state.open_id = id
      state.sticky = rule.sticky
      if (rule.sticky) {
        visibleSticky.add(id)
        state.status = 'pending'
      }
      runtime.__history.unshift({ id, title: rule.title || '定时提醒', at: now, result: 'pending' })
      runtime.__history = runtime.__history.slice(0, 50)
    } catch (error) {
      state.status = 'error'
      await plugin.log.error('publish due failed', { ruleId: rule.id, error: String(error) })
    }
  }
  if (JSON.stringify(runtime) !== before) await plugin.storage.set(RUNTIME_KEY, runtime)
  firstTick = false
  return runtime
}

async function dismissCard(key) {
  const signal = await plugin.events.publish({
    eventType: 'reminder.timer.due', kind: 'timer', title: '', payload: { dismiss: true }, dedupeKey: key,
  })
  await plugin.events.close(signal.id)
}

async function handleResolved(detail) {
  if (detail?.kind !== 'timer' || !detail.payload?.rule_id) return
  const { payload, actionId, resolutionKind, eventId } = detail
  const ruleId = payload.rule_id
  const snooze = SNOOZE_MINUTES.find(minutes => actionId === `snooze_${minutes}`)
  const result = resolutionKind === 'dismissed' || resolutionKind === 'expired' ? 'unconfirmed' : actionId
  if (!snooze && !['ack', 'dismiss', 'skip', 'unconfirmed'].includes(result)) return
  const runtime = payload.preview ? null : await loadRuntime()
  const state = runtime?.[ruleId]
  if (!payload.preview && (!state || state.open_id !== eventId)) return
  if (payload.sticky && (snooze || actionId === 'ack' || actionId === 'skip')) {
    const key = payload.preview ? `reminder.timer.preview:${ruleId}` : `reminder.timer.due:${ruleId}`
    await dismissCard(key).catch(error => plugin.log.warn('dismiss failed', { error: String(error) }))
  }
  if (payload.preview) return
  visibleSticky.delete(eventId)
  state.open_id = null
  const entry = runtime.__history.find(item => item.id === eventId)
  if (entry) entry.result = result === 'skip' ? 'dismiss' : result
  const rule = (await loadConfig()).rules.find(item => item.id === ruleId && item.enabled)
  if (rule && state.started_at === (rule.started_at || 0)) {
    const now = nowTs()
    state.status = rule.mode === 'once' ? 'done' : 'scheduled'
    if (snooze) {
      state.snooze_until = now + snooze * 60
      state.next_at = nextOpening(rule, state.snooze_until)
      state.status = 'snoozed'
    } else if (result === 'ack' && ['interval', 'fixed'].includes(rule.mode)) {
      advance(rule, state, now)
    } else if (rule.mode === 'fixed' && state.next_at <= now) {
      const step = rule.interval_minutes * 60
      const missed = Math.floor((now - state.next_at) / step) + 1
      state.next_at = nextOpening(rule, state.next_at + missed * step)
    } else if (rule.mode === 'daily' && state.sticky) {
      state.next_at = nextDaily(rule, state, now + 1)
    }
  }
  await plugin.storage.set(RUNTIME_KEY, runtime)
  return runtime
}

let timer
let queue = Promise.resolve()
function enqueue(task) {
  queue = queue.then(task).catch(error => console.error('[timer]', error)).then(runtime => {
    if (!runtime && task !== onMinuteTick) return
    const now = Date.now()
    let deadline = Math.floor((now - 2000) / 60000) * 60000 + 62000
    for (const state of Object.values(runtime || {})) {
      if (state.next_at * 1000 > now && state.status !== 'pending') deadline = Math.min(deadline, state.next_at * 1000)
    }
    clearTimeout(timer)
    timer = setTimeout(() => enqueue(onMinuteTick), deadline - now)
  })
}

window.addEventListener('catrace:plugin-event-resolved', event => enqueue(() => handleResolved(event.detail)))
await plugin.log.info('timer background loaded')
timer = setTimeout(() => enqueue(onMinuteTick), 0)
