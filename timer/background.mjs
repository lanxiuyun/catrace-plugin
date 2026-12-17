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

/** @type {Map<string, number>} ruleId -> snooze-until epoch ms */
const snoozeUntil = new Map()
/** @type {Map<string, number>} ruleId -> last-sent epoch ms (1s debounce) */
const lastSent = new Map()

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
    ts: Math.floor(d.getTime() / 1000),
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

function normalizeMode(mode) {
  if (mode === 'daily') return 'daily'
  return 'interval'
}

function wantsResetOnRest(r) {
  return !!(r && r.reset_on_rest)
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
    if (eye && !eye.builtin) eye.builtin = 'eye'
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
      mode: normalizeMode(r && r.mode),
      interval_minutes: clamp(
        Number(r && r.interval_minutes) || 60,
        MIN_INTERVAL,
        MAX_INTERVAL,
      ),
      reset_on_rest: wantsResetOnRest(r),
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
      sound_volume: clamp(Number(r && r.sound_volume) || 0.8, 0, 1),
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

function actionLabel(locale, id) {
  const map = {
    zh: { ack: '知道了', snooze_5: '5 分钟后', skip: '跳过' },
    en: { ack: 'Got it', snooze_5: 'Snooze 5m', skip: 'Skip' },
  }
  const table = isZh(locale) ? map.zh : map.en
  return table[id] || id
}

function ruleTitle(rule, locale) {
  const t = (rule.title || '').trim()
  return t || defaultTitle(locale)
}

function ruleBody(rule, locale) {
  const b = (rule.body || '').trim()
  return b || defaultBody(locale)
}

function isSnoozed(ruleId) {
  const until = snoozeUntil.get(ruleId)
  return until != null && until > Date.now()
}

function canSend(ruleId) {
  const last = lastSent.get(ruleId)
  return last == null || Date.now() - last >= 1000
}

function markSent(ruleId) {
  lastSent.set(ruleId, Date.now())
}

function clearSnooze(ruleId) {
  snoozeUntil.delete(ruleId)
}

function snooze(ruleId, minutes) {
  const m = clamp(Number(minutes) || 5, 1, MAX_INTERVAL)
  snoozeUntil.set(ruleId, Date.now() + m * 60_000)
}

async function loadConfig() {
  const raw = await plugin.config.get()
  return sanitizeSettings(raw || { enabled: true, rules: [] })
}

async function loadRuntime() {
  const raw = await plugin.storage.get(RUNTIME_KEY)
  return raw && typeof raw === 'object' ? raw : {}
}

function applyRuntime(settings, runtime) {
  for (const rule of settings.rules) {
    const st = runtime[rule.id]
    if (!st) continue
    if (st.last_fired_at != null) rule.last_fired_at = Number(st.last_fired_at)
    if (Array.isArray(st.last_daily_keys)) rule.last_daily_keys = [...st.last_daily_keys]
  }
}

async function saveRuntime(settings) {
  const runtime = {}
  for (const rule of settings.rules) {
    runtime[rule.id] = {
      last_fired_at: rule.last_fired_at ?? null,
      last_daily_keys: rule.last_daily_keys || [],
    }
  }
  await plugin.storage.set(RUNTIME_KEY, runtime)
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

async function publishDue(rule, locale) {
  const mode = rule.mode === 'daily' ? 'daily' : 'interval'
  const sticky = !!rule.sticky
  const cardSec = clamp(Number(rule.card_duration_sec) || DEFAULT_CARD_SEC, MIN_CARD_SEC, MAX_CARD_SEC)

  if (rule.sound_enabled) {
    try {
      const pluginDir = await plugin.path.getPluginDir()
      const soundPath = (rule.sound_path || '').trim() || `${pluginDir}/assets/notify.wav`
      await plugin.audio.play(soundPath, { volume: clamp(Number(rule.sound_volume) || 0.8, 0, 1) })
    } catch (e) {
      await plugin.log.warn('timer audio play failed', { ruleId: rule.id, error: String(e) })
    }
  }

  await plugin.events.publish({
    eventType: 'reminder.timer.due',
    kind: 'timer',
    title: ruleTitle(rule, locale),
    body: ruleBody(rule, locale),
    level: 'info',
    sticky,
    actions: [
      { id: 'ack', label: actionLabel(locale, 'ack') },
      { id: 'snooze_5', label: actionLabel(locale, 'snooze_5') },
      { id: 'skip', label: actionLabel(locale, 'skip') },
    ],
    payload: {
      rule_id: rule.id,
      mode,
      sticky,
      auto_hide_ms: sticky ? 0 : cardSec * 1000,
      card_duration_sec: cardSec,
      accent_color: normalizeAccentColor(rule.accent_color),
    },
    dedupeKey: `reminder.timer.due:${rule.id}`,
  })
}

async function onMinuteTick() {
  const settings = await loadConfig()
  if (!settings.enabled) return

  const runtime = await loadRuntime()
  applyRuntime(settings, runtime)

  let activity = { active: false }
  try {
    activity = await plugin.activity.get()
  } catch (e) {
    await plugin.log.warn('plugin.activity.get failed', { error: String(e) })
  }

  const { date, hhmm, ts } = localDateParts()
  const locale = await getLocale()
  let dirty = false

  for (const rule of settings.rules) {
    if (!rule.enabled) continue
    if (isSnoozed(rule.id) || !canSend(rule.id)) continue
    const snoozeAt = snoozeUntil.get(rule.id)
    const snoozeDue = snoozeAt != null && snoozeAt <= Date.now()

    if (rule.mode === 'interval') {
      if (!activity.active) continue
      const interval = clamp(rule.interval_minutes, MIN_INTERVAL, MAX_INTERVAL)
      let overdue = false
      if (snoozeDue) {
        snoozeUntil.delete(rule.id)
        overdue = true
      } else if (rule.last_fired_at == null) {
        // First anchor without fire — avoid burst on enable.
        rule.last_fired_at = ts
        dirty = true
      } else {
        let startTs = Number(rule.last_fired_at) || 0
        if (rule.reset_on_rest) {
          let lastRest = null
          try {
            lastRest = await plugin.activity.getLastRealRest()
          } catch (e) {
            await plugin.log.warn('plugin.activity.getLastRealRest failed', {
              ruleId: rule.id,
              error: String(e),
            })
          }
          const restTs = lastRest != null ? Number(lastRest) : NaN
          if (Number.isFinite(restTs) && restTs > startTs) {
            startTs = restTs
            rule.last_fired_at = restTs
            dirty = true
          }
        }
        overdue = ts - startTs >= interval * 60
      }
      if (overdue) {
        markSent(rule.id)
        rule.last_fired_at = ts
        dirty = true
        try {
          await publishDue(rule, locale)
        } catch (e) {
          await plugin.log.error('publish due failed', { ruleId: rule.id, error: String(e) })
        }
      }
    } else {
      const times = normalizeDailyTimes(rule.daily_times)
      if (snoozeDue) {
        snoozeUntil.delete(rule.id)
      } else {
        if (!times.includes(hhmm)) continue
        const key = todayKey(date, hhmm)
        if ((rule.last_daily_keys || []).includes(key)) continue
        rule.last_daily_keys = pruneDailyKeys([...(rule.last_daily_keys || []), key], date)
      }
      markSent(rule.id)
      dirty = true
      try {
        await publishDue(rule, locale)
      } catch (e) {
        await plugin.log.error('publish due failed', { ruleId: rule.id, error: String(e) })
      }
    }
  }

  if (dirty) {
    try {
      await saveRuntime(settings)
    } catch (e) {
      await plugin.log.error('save runtime failed', { error: String(e) })
    }
  }
}

async function handleResolved(detail) {
  if (!detail || detail.kind !== 'timer') return
  const actionId = detail.actionId || ''
  const payload = detail.payload || {}
  const ruleId = payload.rule_id || payload.ruleId
  if (!ruleId) return

  if (detail.resolutionKind === 'dismissed' && !actionId) {
    await applySkip(ruleId)
    return
  }

  if (detail.resolutionKind !== 'action' && !actionId) return

  let handled = false
  if (actionId === 'ack') {
    await applyAck(ruleId)
    handled = true
  } else if (actionId === 'snooze_5') {
    clearSnooze(ruleId)
    snooze(ruleId, 5)
    handled = true
  } else if (actionId === 'skip') {
    await applySkip(ruleId)
    handled = true
  }

  if (handled && await isStickyCard(payload, ruleId)) {
    await dismissCard(ruleId)
  }
}

async function isStickyCard(payload, ruleId) {
  if (payload && typeof payload.sticky === 'boolean') return payload.sticky
  try {
    const raw = await plugin.config.get()
    const rules = raw && Array.isArray(raw.rules) ? raw.rules : []
    const rule = rules.find((r) => r && r.id === ruleId)
    return !!(rule && rule.sticky)
  } catch {
    return false
  }
}

async function dismissCard(ruleId) {
  await plugin.events.publish({
    eventType: 'reminder.timer.due',
    kind: 'timer',
    title: '',
    body: '',
    payload: { rule_id: ruleId, dismiss: true },
    dedupeKey: `reminder.timer.due:${ruleId}`,
  })
}

async function applyAck(ruleId) {
  clearSnooze(ruleId)
  const settings = await loadConfig()
  const runtime = await loadRuntime()
  applyRuntime(settings, runtime)
  const rule = settings.rules.find((r) => r.id === ruleId)
  if (!rule) return
  if (rule.mode === 'interval') {
    rule.last_fired_at = nowTs()
    await saveRuntime(settings)
  }
}

async function applySkip(ruleId) {
  clearSnooze(ruleId)
  const settings = await loadConfig()
  const runtime = await loadRuntime()
  applyRuntime(settings, runtime)
  const rule = settings.rules.find((r) => r.id === ruleId)
  if (!rule) return
  const { date, hhmm, ts } = localDateParts()
  if (rule.mode === 'interval') {
    rule.last_fired_at = ts
  } else {
    const key = todayKey(date, hhmm)
    if (!(rule.last_daily_keys || []).includes(key)) {
      rule.last_daily_keys = pruneDailyKeys([...(rule.last_daily_keys || []), key], date)
    }
  }
  await saveRuntime(settings)
}

function msUntilNextMinute() {
  const now = Date.now()
  return 60_000 - (now % 60_000) + 50
}

function scheduleMinuteLoop() {
  const run = () => {
    onMinuteTick().catch((e) => console.error('[timer] tick failed', e))
  }
  setTimeout(() => {
    run()
    setInterval(run, 60_000)
  }, msUntilNextMinute())
}

window.addEventListener('catrace:plugin-event-resolved', (ev) => {
  const detail = ev && ev.detail
  handleResolved(detail).catch((e) => console.error('[timer] resolve handler failed', e))
})

await plugin.log.info('timer background loaded')
scheduleMinuteLoop()
