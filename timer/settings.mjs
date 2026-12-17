/** Timer settings: self-contained React function component, injected plugin facade. */
const React = globalThis.__CATRACE_REACT__ || {}
const HeroUI = globalThis.__CATRACE_HEROUI__ || {}
const { SettingsCard, SettingsCardRow } = globalThis.__CATRACE_SETTINGS_UI__ || {}
const { createElement: h, useState, useEffect, useMemo, useRef } = React
const {
  AlertContent, AlertDescription, AlertIndicator, AlertRoot,
  AlertDialogBackdrop, AlertDialogBody, AlertDialogCloseTrigger, AlertDialogContainer, AlertDialogDialog,
  AlertDialogFooter, AlertDialogHeader, AlertDialogHeading, AlertDialogIcon,
  Button, CardContent, CardHeader, CardRoot, Chip, Input,
  NumberFieldDecrementButton, NumberFieldGroup, NumberFieldIncrementButton, NumberFieldInput, NumberFieldRoot,
  SliderFill, SliderRoot, SliderThumb, SliderTrack,
  SwitchContent, SwitchControl, SwitchRoot, SwitchThumb, TextArea,
  ToggleButton, ToggleButtonGroup, ToggleButtonGroupSeparator,
} = HeroUI
if (typeof h !== 'function' || !Button || !CardRoot || !Chip || !Input || !NumberFieldRoot
  || !SwitchRoot || !SliderRoot || !TextArea || !ToggleButtonGroup || !AlertRoot || !AlertDialogBackdrop) {
  throw new Error('Catrace React/HeroUI runtime missing')
}
if (!SettingsCard || !SettingsCardRow) throw new Error('Catrace settings UI runtime missing')
const MAX_RULES = 20
const MAX_DAILY_TIMES = 8
const MIN_INTERVAL = 1
const MAX_INTERVAL = 24 * 60
const MIN_CARD_SEC = 3
const MAX_CARD_SEC = 600
const DEFAULT_CARD_SEC = 8
const CSS = `
.timer-settings{width:100%;min-width:0;display:flex;flex-direction:column;gap:1.25rem}
.timer-settings__head{display:flex;align-items:flex-start;justify-content:space-between;gap:.75rem;flex-wrap:wrap}
.timer-settings__heading-row{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap}
.timer-settings__heading{margin:0;font-size:.875rem;font-weight:700;line-height:1.4}
.timer-settings__actions{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap}
.timer-settings__saving{font-size:.75rem;color:var(--ct-text-muted)}
.timer-settings__list{display:flex;flex-direction:column;gap:.75rem;min-width:0}
.timer-settings__empty{margin:0;padding:.5rem 0;font-size:.8125rem;color:var(--ct-text-muted)}
.timer-rule{min-width:0}
.timer-rule.is-off{background:var(--ct-surface-2);border:1px dashed var(--ct-border);box-shadow:none}
.timer-rule.is-off .timer-rule__title{color:var(--ct-text-muted)}
.timer-rule.is-off .timer-rule__title-row .chip{opacity:.55}
.timer-rule.is-off .timer-rule__body{opacity:.65}
.timer-rule.is-off:not(.is-editing) .timer-rule__actions > .button{opacity:.55}
.timer-rule.is-off:not(.is-editing) .timer-rule__actions > .button:hover{opacity:.85}
.timer-rule__head{display:flex;flex-direction:row;align-items:flex-start;justify-content:space-between;gap:.75rem;flex-wrap:wrap}
.timer-rule__title-row{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap;min-width:0}
.timer-rule__title{margin:0;font-size:.875rem;font-weight:600;line-height:1.4}
.timer-rule__actions{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap}
.timer-rule__content{min-width:0}
.timer-rule__body{margin:0;font-size:.8125rem;line-height:1.5;color:var(--ct-text-muted);white-space:pre-wrap;overflow-wrap:anywhere}
.timer-editor{display:flex;flex-direction:column;gap:.875rem;padding-top:.75rem;border-top:1px solid var(--ct-border);min-width:0}
.timer-editor__foot{display:flex;justify-content:flex-end;gap:.5rem;padding-top:.25rem}
.timer-control{display:flex;align-items:center;justify-content:flex-end;gap:.5rem;flex-wrap:wrap;min-width:0}
.timer-times{display:flex;flex-direction:column;gap:.5rem;width:100%;min-width:0}
.timer-chips{display:flex;align-items:center;gap:.375rem;flex-wrap:wrap;min-width:0}
.timer-time-add{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap;align-self:flex-start;max-width:100%}
.timer-chip-remove{width:1rem;height:1rem;min-width:1rem;min-height:1rem;margin:0;padding:0;border-radius:999px;color:inherit;line-height:1}
.timer-chip-remove:hover{background:var(--ct-surface-2);color:var(--ct-text)}
.timer-unit{font-size:.75rem;color:var(--ct-text-muted);white-space:nowrap}
.timer-num{width:9rem;max-width:100%}
.timer-num--time{width:7.5rem}
.timer-input{width:100%;min-width:0}
.timer-color-input{-webkit-appearance:none;appearance:none;width:2.25rem;height:2rem;padding:.1875rem;border:1px solid var(--ct-border);border-radius:.5rem;background:var(--ct-surface);cursor:pointer}
.timer-color-input::-webkit-color-swatch-wrapper{padding:0}
.timer-color-input::-webkit-color-swatch{border:0;border-radius:.3125rem}
.timer-color-value{font-size:.75rem;color:var(--ct-text-muted);font-variant-numeric:tabular-nums}
.timer-slider{width:8rem}
.timer-value{min-width:2.5rem;text-align:right;font-size:.75rem;color:var(--ct-text-muted);font-variant-numeric:tabular-nums}
.timer-audio{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap;width:100%}
.timer-audio__input{flex:1 1 12rem;min-width:8rem}
.timer-logs{display:flex;flex-direction:column;gap:.25rem;min-width:0}
.timer-logs__bar{display:flex;align-items:center;justify-content:space-between;gap:.5rem;padding-bottom:.25rem}
.timer-logs__title{font-size:.75rem;color:var(--ct-text-muted)}
.timer-log-list{max-height:8.5rem;overflow:auto;display:flex;flex-direction:column}
.timer-log-item{display:flex;gap:.5rem;font-size:.75rem;line-height:1.5;padding:.375rem 0;border-top:1px solid var(--ct-border)}
.timer-log-item:first-child{border-top:0}
.timer-log-time{flex-shrink:0;color:var(--ct-text-muted);font-variant-numeric:tabular-nums}
.timer-log-text{overflow-wrap:anywhere}
.timer-log-item.is-err{color:var(--ct-error-strong)}
.timer-log-item.is-warn{color:var(--ct-warning-strong)}
.timer-log-item.is-ok{color:var(--ct-success-strong)}
.timer-log-empty{font-size:.75rem;color:var(--ct-text-muted)}
.timer-confirm-desc{margin:0;font-size:.8125rem;line-height:1.5;color:var(--ct-text-muted)}
`
function ensureStyles() {
  if (typeof document === 'undefined') return
  let el = document.getElementById('catrace-plugin-timer-settings-css')
  if (!el) { el = document.createElement('style'); el.id = 'catrace-plugin-timer-settings-css'; document.head.appendChild(el) }
  el.textContent = plugin.theme.css(CSS)
}
let themeAccentHex = ''
function themeAccentColor() {
  if (themeAccentHex) return themeAccentHex
  if (typeof document === 'undefined' || !document.body) return '#0485f7'
  try {
    const probe = document.createElement('span')
    probe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;color:var(--accent)'
    document.body.appendChild(probe)
    const computed = getComputedStyle(probe).color
    probe.remove()
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return '#0485f7'
    ctx.fillStyle = '#010203'
    ctx.fillStyle = computed
    ctx.fillRect(0, 0, 1, 1)
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
    if (r === 1 && g === 2 && b === 3) return '#0485f7'
    themeAccentHex = `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`
    return themeAccentHex
  } catch {
    return '#0485f7'
  }
}
function colorInputValue(color) {
  const value = normalizeAccentColor(color) || themeAccentColor()
  return value.length === 4 ? '#' + value.slice(1).split('').map((c) => c + c).join('') : value
}

function newRuleId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return `rule_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`
}

function normalizeMode(mode) {
  if (mode === 'daily') return 'daily'
  return 'interval'
}

function wantsResetOnRest(r) {
  return !!(r && r.reset_on_rest)
}

const BUILTIN_EYE_ID = '__builtin_eye__'
const EYE_FIXED = {
  title: '护眼提醒',
  mode: 'interval',
  interval_minutes: 20,
  reset_on_rest: true,
  daily_times: [],
}

function isEyeRule(r) {
  return !!(r && (r.builtin === 'eye' || r.id === BUILTIN_EYE_ID))
}

function applyEyeFixed(rule) {
  if (!rule) return rule
  rule.id = BUILTIN_EYE_ID
  rule.builtin = 'eye'
  rule.title = EYE_FIXED.title
  rule.mode = EYE_FIXED.mode
  // interval_minutes is user-tunable for the eye sample
  rule.reset_on_rest = EYE_FIXED.reset_on_rest
  rule.daily_times = []
  if (rule.interval_minutes == null || !Number.isFinite(Number(rule.interval_minutes))) {
    rule.interval_minutes = EYE_FIXED.interval_minutes
  } else {
    rule.interval_minutes = clamp(rule.interval_minutes, MIN_INTERVAL, MAX_INTERVAL)
  }
  return rule
}

function isValidHexColor(s) {
  if (typeof s !== 'string') return false
  return /^#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{3})$/.test(s.trim())
}

function normalizeAccentColor(s) {
  const v = String(s || '').trim().toLowerCase()
  return isValidHexColor(v) ? v : ''
}

function createRule(partial = {}) {
  return {
    id: newRuleId(),
    enabled: true,
    title: '',
    body: '',
    mode: 'interval',
    interval_minutes: 60,
    reset_on_rest: false,
    sticky: false,
    card_duration_sec: DEFAULT_CARD_SEC,
    daily_times: [],
    last_fired_at: null,
    last_daily_keys: [],
    builtin: null,
    accent_color: '',
    sound_enabled: false,
    sound_path: '',
    sound_volume: 0.8,
    ...partial,
  }
}

function builtinEyeRule() {
  return applyEyeFixed(
    createRule({
      enabled: true,
      body: '远眺一下，放松眼睛。',
      sticky: false,
      card_duration_sec: 25,
      accent_color: '',
      sound_enabled: false,
      sound_path: '',
      sound_volume: 0.8,
    }),
  )
}

function ensureBuiltinEyeRule(settings) {
  if (!Array.isArray(settings.rules)) settings.rules = []
  const eyes = settings.rules.filter((r) => isEyeRule(r))
  const others = settings.rules.filter((r) => !isEyeRule(r))
  let eye
  if (eyes.length) {
    eye = eyes[0]
    applyEyeFixed(eye)
    if (eye.body == null || eye.body === '') eye.body = '远眺一下，放松眼睛。'
    if (eye.card_duration_sec == null) eye.card_duration_sec = 25
    if (eye.sticky == null) eye.sticky = false
    if (eye.enabled == null) eye.enabled = true
  } else {
    eye = builtinEyeRule()
  }
  settings.rules = [eye, ...others]
}

function normalizeHhmm(raw) {
  const m = String(raw || '')
    .trim()
    .match(/^(\d{1,2}):(\d{1,2})$/)
  if (!m) return null
  const hh = Number(m[1])
  const min = Number(m[2])
  if (!Number.isFinite(hh) || !Number.isFinite(min) || hh > 23 || min > 59) return null
  return `${String(hh).padStart(2, '0')}:${String(min).padStart(2, '0')}`
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, Number(n) || min))
}

function portableSettings(settings) {
  return {
    enabled: settings.enabled !== false,
    rules: (settings.rules || []).slice(0, MAX_RULES).map((r) => {
      const eye = isEyeRule(r)
      return {
        id: eye ? BUILTIN_EYE_ID : r.id || newRuleId(),
        enabled: r.enabled !== false,
        title: eye ? EYE_FIXED.title : r.title || '',
        body: r.body || '',
        mode: eye ? EYE_FIXED.mode : normalizeMode(r.mode),
        interval_minutes: clamp(
          eye ? (r.interval_minutes || EYE_FIXED.interval_minutes) : (r.interval_minutes || 60),
          MIN_INTERVAL,
          MAX_INTERVAL,
        ),
        reset_on_rest: eye ? EYE_FIXED.reset_on_rest : wantsResetOnRest(r),
        sticky: !!r.sticky,
        card_duration_sec: clamp(r.card_duration_sec || DEFAULT_CARD_SEC, MIN_CARD_SEC, MAX_CARD_SEC),
        daily_times: eye
          ? []
          : (r.daily_times || [])
              .map(normalizeHhmm)
              .filter(Boolean)
              .filter((v, i, a) => a.indexOf(v) === i)
              .sort()
              .slice(0, MAX_DAILY_TIMES),
        builtin: eye ? 'eye' : r.builtin || null,
        last_fired_at: null,
        last_daily_keys: [],
        accent_color: normalizeAccentColor(r.accent_color),
        sound_enabled: !!r.sound_enabled,
        sound_path: (r.sound_path || '').trim(),
        sound_volume: clamp(r.sound_volume == null ? 0.8 : r.sound_volume, 0, 1),
      }
    }),
  }
}


function earliestDailyMinutes(rule) {
  const times = Array.isArray(rule.daily_times) ? rule.daily_times : []
  let min = Number.POSITIVE_INFINITY
  for (const t of times) {
    const m = String(t || '').match(/^(\d{1,2}):(\d{1,2})$/)
    if (!m) continue
    const mins = Number(m[1]) * 60 + Number(m[2])
    if (Number.isFinite(mins) && mins < min) min = mins
  }
  return min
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

async function getLocale() {
  try {
    if (plugin.i18n && typeof plugin.i18n.getLocale === 'function') {
      const lang = String((await plugin.i18n.getLocale()) || '').trim()
      if (lang) return isZh(lang) ? 'zh-CN' : 'en-US'
    }
  } catch {
    /* ignore */
  }
  return 'zh-CN'
}

function compareRules(a, b) {
  // 1) enabled first
  const ae = a.enabled !== false ? 1 : 0
  const be = b.enabled !== false ? 1 : 0
  if (ae !== be) return be - ae

  // 2) interval before daily
  const am = normalizeMode(a.mode) === 'daily' ? 1 : 0
  const bm = normalizeMode(b.mode) === 'daily' ? 1 : 0
  if (am !== bm) return am - bm

  // 3) interval: by minutes asc; daily: by earliest time asc
  if (am === 0) {
    const ai = clamp(a.interval_minutes || 0, MIN_INTERVAL, MAX_INTERVAL)
    const bi = clamp(b.interval_minutes || 0, MIN_INTERVAL, MAX_INTERVAL)
    if (ai !== bi) return ai - bi
  } else {
    const at = earliestDailyMinutes(a)
    const bt = earliestDailyMinutes(b)
    if (at !== bt) return at - bt
  }

  // stable-ish fallback: title
  return String(a.title || '').localeCompare(String(b.title || ''), 'zh')
}

function ruleMetaParts(rule) {
  const stayLabel = rule.sticky
    ? '卡片常驻'
    : `停留 ${clamp(rule.card_duration_sec || DEFAULT_CARD_SEC, MIN_CARD_SEC, MAX_CARD_SEC)}s`
  let schedule = { kind: 'interval', label: '未设置时间点' }
  if (rule.mode === 'interval') {
    schedule = { kind: 'interval', label: `每 ${rule.interval_minutes} 分钟` }
  } else if (rule.daily_times && rule.daily_times.length) {
    schedule = {
      kind: 'daily',
      label:
        rule.daily_times.length === 1
          ? `定点 ${rule.daily_times[0]}`
          : `定点 ${rule.daily_times.join(', ')}`,
    }
  } else {
    schedule = { kind: 'daily', label: '未设置时间点' }
  }
  return {
    schedule,
    stay: stayLabel,
    restReset: rule.mode === 'interval' && !!rule.reset_on_rest,
  }
}


export default function TimerSettings() {
  const [settings, setSettings] = useState({ enabled: true, rules: [] })
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [saving, setSaving] = useState(false)
  const [testingId, setTestingId] = useState(null)
  const [editingId, setEditingId] = useState(null)
  const [form, setForm] = useState(() => createRule({ interval_minutes: 20 }))
  const [draftHour, setDraftHour] = useState(9)
  const [draftMinute, setDraftMinute] = useState(0)
  const [logs, setLogs] = useState([])
  const [deleteId, setDeleteId] = useState(null)
  const latest = useRef(settings)
  const pending = useRef(null)
  const timer = useRef(null)
  const queue = useRef(Promise.resolve())
  const mounted = useRef(false)
  const testing = useRef(false)
  const pushLog = (type, text) => {
    if (!mounted.current) return
    setLogs((old) => [{ id: newRuleId(), type, text: String(text), time: new Date().toLocaleTimeString() }, ...old].slice(0, 50))
  }
  const persist = (snapshot) => {
    if (mounted.current) setSaving(true)
    // The host owns enabled. A pending form save must never re-enable a plugin being stopped.
    const { enabled: _enabled, ...portable } = portableSettings(snapshot)
    const result = queue.current.catch(() => {}).then(() => plugin.config.set(portable))
    queue.current = result
    void result.catch((e) => pushLog('err', `保存失败：${String(e)}`)).finally(() => {
      if (mounted.current && queue.current === result) setSaving(false)
    })
    return result
  }
  useEffect(() => {
    mounted.current = true
    ensureStyles()
    return () => {
      mounted.current = false
      if (timer.current) clearTimeout(timer.current)
      if (pending.current) { void persist(pending.current).catch(() => {}); pending.current = null }
    }
  }, [])
  useEffect(() => {
    let alive = true
    setLoading(true)
    setLoadError('')
    void plugin.config.get().then((raw) => {
      if (!alive) return
      const next = portableSettings(raw && typeof raw === 'object' ? raw : { enabled: true, rules: [] })
      ensureBuiltinEyeRule(next)
      latest.current = next
      setSettings(next)
    }).catch((e) => { if (alive) { setLoadError(`加载失败：${String(e)}`); pushLog('err', '加载失败') } }).finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [attempt])
  const patch = (mutator) => {
    const next = { ...latest.current, rules: latest.current.rules.map((r) => ({ ...r, daily_times: [...(r.daily_times || [])], last_daily_keys: [...(r.last_daily_keys || [])] })) }
    mutator(next)
    latest.current = next
    setSettings(next)
    pending.current = next
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      const snapshot = pending.current
      pending.current = null
      if (snapshot) void persist(snapshot).catch(() => {})
    }, 400)
  }
  const updateForm = (update) => setForm((old) => ({ ...old, ...update }))
  const resetDraftTime = () => { setDraftHour(9); setDraftMinute(0) }
  const openCreate = () => {
    if (latest.current.rules.length >= MAX_RULES) { pushLog('warn', `最多 ${MAX_RULES} 条提醒`); return }
    setEditingId('__new__')
    setForm(createRule({ interval_minutes: 20 }))
    resetDraftTime()
    setDeleteId(null)
  }
  const openEdit = (rule) => {
    const next = { ...rule, daily_times: [...(rule.daily_times || [])] }
    if (isEyeRule(next)) applyEyeFixed(next)
    setForm(next)
    setEditingId(rule.id)
    resetDraftTime()
    setDeleteId(null)
  }
  const closeEditor = () => { setEditingId(null); resetDraftTime() }
  const addDailyTime = () => {
    const hh = Math.round(clamp(draftHour, 0, 23)), mm = Math.round(clamp(draftMinute, 0, 59))
    setDraftHour(hh); setDraftMinute(mm)
    const time = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
    if (form.daily_times.includes(time)) { pushLog('warn', '时间点已存在'); return }
    if (form.daily_times.length >= MAX_DAILY_TIMES) { pushLog('warn', `最多 ${MAX_DAILY_TIMES} 个时间点`); return }
    updateForm({ daily_times: [...form.daily_times, time].sort() })
  }
  const saveEditor = () => {
    const existing = latest.current.rules.find((r) => r.id === editingId)
    const eye = isEyeRule(existing)
    if (!eye && form.mode === 'daily' && !form.daily_times.length) { pushLog('err', '请至少添加一个时间点'); return }
    if (editingId === '__new__' && latest.current.rules.length >= MAX_RULES) { pushLog('warn', `最多 ${MAX_RULES} 条提醒`); return }
    const rule = portableSettings({ rules: [{ ...form, id: existing?.id || form.id, enabled: existing ? existing.enabled : true, title: eye ? EYE_FIXED.title : form.title.trim() || '定时提醒', body: existing ? form.body.trim() : form.body.trim() || '该处理这件事了。', reset_on_rest: eye || (form.mode === 'interval' && form.reset_on_rest) }] }).rules[0]
    if (eye) applyEyeFixed(rule)
    patch((next) => {
      if (existing) next.rules = next.rules.map((r) => r.id === existing.id ? rule : r)
      else next.rules.unshift(rule)
    })
    closeEditor()
  }
  const removeRule = (id) => {
    const rule = latest.current.rules.find((r) => r.id === id)
    if (!rule || rule.builtin || isEyeRule(rule)) { pushLog('warn', '内置提醒不可删除'); return }
    patch((next) => { next.rules = next.rules.filter((r) => r.id !== id) })
    setDeleteId(null)
  }
  const playSound = async (rule) => {
    const dir = await plugin.path.getPluginDir()
    return plugin.audio.play(rule.sound_path?.trim() || `${dir}/assets/notify.wav`, { volume: clamp(rule.sound_volume, 0, 1) })
  }
  const playPreview = async () => {
    try { await playSound(form); pushLog('ok', '正在预览') }
    catch (e) { pushLog('err', `预览失败：${String(e)}`) }
  }
  const pickSound = async () => {
    const editor = editingId
    try {
      const path = await plugin.dialog.showOpenDialog({ filters: [{ name: 'Audio', extensions: ['wav', 'mp3', 'ogg', 'flac'] }, { name: 'All', extensions: ['*'] }] })
      if (mounted.current && path) {
        // File dialogs are modal; only apply to the editor that initiated the request.
        setForm((old) => old.id === form.id && editor ? { ...old, sound_path: Array.isArray(path) ? path[0] : path } : old)
      }
    } catch (e) { pushLog('err', `选择文件失败：${String(e)}`) }
  }
  const sendTest = async (rule) => {
    if (testing.current) return
    testing.current = true
    setTestingId(rule.id)
    try {
      if (rule.sound_enabled) {
        try { await playSound(rule) } catch (e) { pushLog('warn', `测试提示音失败：${String(e)}`) }
      }
      const locale = await getLocale()
      await plugin.events.publish({
        eventType: 'reminder.timer.due', kind: 'timer', level: 'info',
        title: rule.title.trim() || defaultTitle(locale), body: rule.body.trim() || defaultBody(locale), sticky: !!rule.sticky,
        actions: ['ack', 'snooze_5', 'skip'].map((id) => ({ id, label: actionLabel(locale, id) })),
        payload: { rule_id: rule.id, mode: normalizeMode(rule.mode), sticky: !!rule.sticky, auto_hide_ms: rule.sticky ? 0 : clamp(rule.card_duration_sec || DEFAULT_CARD_SEC, MIN_CARD_SEC, MAX_CARD_SEC) * 1000, card_duration_sec: clamp(rule.card_duration_sec || DEFAULT_CARD_SEC, MIN_CARD_SEC, MAX_CARD_SEC), accent_color: normalizeAccentColor(rule.accent_color) },
        dedupeKey: `reminder.timer.due:${rule.id}`,
      })
      pushLog('ok', '已发送测试通知')
      await new Promise((resolve) => setTimeout(resolve, 1000))
    } catch (e) { pushLog('err', `发送失败：${String(e)}`) }
    finally { testing.current = false; if (mounted.current) setTestingId(null) }
  }
  const rules = useMemo(() => [...settings.rules].sort(compareRules), [settings.rules])
  const creating = editingId === '__new__'
  const button = (text, onClick, options = {}) => h(Button, { size: 'sm', variant: 'secondary', onClick, ...options }, text)
  const numberField = (value, onChange, min, max, label, options = {}) => h(NumberFieldRoot, {
    variant: 'secondary',
    className: `timer-num${options.className ? ` ${options.className}` : ''}`,
    value,
    minValue: min,
    maxValue: max,
    step: 1,
    formatOptions: { useGrouping: false },
    isDisabled: options.isDisabled,
    'aria-label': label,
    onChange: (next) => {
      if (!Number.isFinite(next)) return
      if (next < min || next > max) return
      onChange(Math.round(next))
    },
  }, h(NumberFieldGroup, null,
    h(NumberFieldDecrementButton, { 'aria-label': `减少${label}` }),
    h(NumberFieldInput, null),
    h(NumberFieldIncrementButton, { 'aria-label': `增加${label}` })))
  const switchControl = (checked, onChange, ariaLabel, isDisabled = false) => h(SwitchRoot, {
    size: 'sm',
    isSelected: checked,
    isDisabled,
    'aria-label': ariaLabel,
    onChange,
  }, h(SwitchContent, null, h(SwitchControl, null, h(SwitchThumb))))
  const tag = (text, color = 'default', key = text) => h(Chip, { key, size: 'sm', variant: 'soft', color }, text)
  const timeChip = (time) => h(Chip, { key: time, size: 'sm', variant: 'soft', color: 'accent' },
    h('span', null, time),
    h(Button, {
      isIconOnly: true,
      size: 'sm',
      variant: 'ghost',
      className: 'timer-chip-remove',
      'aria-label': `删除时间点 ${time}`,
      onClick: () => updateForm({ daily_times: form.daily_times.filter((t) => t !== time) }),
    }, '×'))
  const modeSegments = (eye) => h(ToggleButtonGroup, {
    size: 'sm',
    selectionMode: 'single',
    disallowEmptySelection: true,
    selectedKeys: [eye ? 'interval' : form.mode],
    isDisabled: eye,
    'aria-label': '提醒方式',
    onSelectionChange: (keys) => {
      const next = keys instanceof Set ? [...keys][0] : Array.isArray(keys) ? keys[0] : keys
      if (!eye && next != null) updateForm({ mode: String(next) })
    },
  },
    h(ToggleButton, { id: 'interval', key: 'interval' }, '时间间隔'),
    h(ToggleButton, { id: 'daily', key: 'daily' }, h(ToggleButtonGroupSeparator, { key: 'separator' }), '每日定点'))
  const renderEditor = () => {
    const eye = isEyeRule(settings.rules.find((r) => r.id === editingId))
    const intervalMode = eye || form.mode === 'interval'
    return h('div', { className: 'timer-editor' },
      !eye ? h(SettingsCardRow, {
        key: 'title',
        title: '标题',
        stack: true,
        control: h(Input, { variant: 'secondary', className: 'timer-input', value: form.title, placeholder: '例如：护眼提醒', 'aria-label': '标题', onChange: (e) => updateForm({ title: e.target.value }) }),
      }) : null,
      h(SettingsCardRow, {
        key: 'body',
        title: '正文',
        stack: true,
        control: h(TextArea, { variant: 'secondary', className: 'timer-input', rows: 2, value: form.body, placeholder: '远眺一下，放松眼睛。', 'aria-label': '正文', onChange: (e) => updateForm({ body: e.target.value }) }),
      }),
      h(SettingsCardRow, {
        key: 'mode',
        title: '提醒方式',
        description: eye ? '护眼提醒固定使用时间间隔' : intervalMode ? '按间隔循环提醒，仅在有电脑操作时触发' : '每天到设定时间点提醒',
        control: modeSegments(eye),
      }),
      intervalMode
        ? h(React.Fragment, null,
            h(SettingsCardRow, {
              key: 'interval',
              title: '提醒间隔',
              description: '有电脑操作时每隔设定分钟数提醒一次',
              control: h('div', { className: 'timer-control' },
                numberField(form.interval_minutes, (v) => updateForm({ interval_minutes: v }), MIN_INTERVAL, MAX_INTERVAL, '间隔分钟'),
                h('span', { className: 'timer-unit' }, '分钟')),
            }),
            h(SettingsCardRow, {
              key: 'rest',
              title: '休息后重置',
              description: eye ? '护眼提醒固定开启：检测到真实休息后，从休息结束重新计时' : '检测到真实休息后，从休息结束重新计时',
              control: switchControl(eye ? true : !!form.reset_on_rest, (v) => updateForm({ reset_on_rest: v }), '休息后重置', eye),
            }))
        : h(SettingsCardRow, {
            key: 'daily',
            title: '每日时间',
            description: `每天到这些时间点提醒，最多 ${MAX_DAILY_TIMES} 个`,
            stack: true,
            control: h('div', { className: 'timer-times' },
              h('div', { className: 'timer-chips' },
                form.daily_times.length
                  ? form.daily_times.map(timeChip)
                  : h('span', { className: 'timer-unit' }, '尚未添加时间点')),
              h('div', {
                className: 'timer-time-add',
                onKeyDown: (e) => { if (e.key === 'Enter') { e.preventDefault(); addDailyTime() } },
              },
                numberField(draftHour, setDraftHour, 0, 23, '小时', { className: 'timer-num--time' }),
                h('span', { className: 'timer-unit' }, '时'),
                numberField(draftMinute, setDraftMinute, 0, 59, '分钟', { className: 'timer-num--time' }),
                h('span', { className: 'timer-unit' }, '分'),
                button('添加', addDailyTime, { variant: 'secondary', isDisabled: form.daily_times.length >= MAX_DAILY_TIMES }))),
          }),
      h(SettingsCardRow, {
        key: 'sticky',
        title: '卡片常驻',
        description: '开启后提醒卡不会自动收起，需要手动关闭',
        control: switchControl(!!form.sticky, (v) => updateForm({ sticky: v }), '卡片常驻'),
      }),
      !form.sticky ? h(SettingsCardRow, {
        key: 'duration',
        title: '显示时长',
        description: '自动收起前的停留时间',
        control: h('div', { className: 'timer-control' },
          numberField(form.card_duration_sec, (v) => updateForm({ card_duration_sec: v }), MIN_CARD_SEC, MAX_CARD_SEC, '显示时长'),
          h('span', { className: 'timer-unit' }, '秒')),
      }) : null,
      h(SettingsCardRow, {
        key: 'color',
        title: '颜色',
        description: '不设置时跟随 Catrace 主题强调色',
        control: h('div', { className: 'timer-control' },
          h('input', { type: 'color', className: 'timer-color-input', value: colorInputValue(form.accent_color), 'aria-label': '卡片颜色', onChange: (e) => updateForm({ accent_color: e.target.value }) }),
          h('span', { className: 'timer-color-value' }, form.accent_color || '跟随主题'),
          form.accent_color ? button('恢复默认', () => updateForm({ accent_color: '' }), { variant: 'tertiary' }) : null),
      }),
      h(SettingsCardRow, {
        key: 'sound',
        title: '提示音',
        description: '触发提醒时播放提示音',
        control: switchControl(!!form.sound_enabled, (v) => updateForm({ sound_enabled: v }), '触发时播放提示音'),
      }),
      form.sound_enabled ? h(SettingsCardRow, {
        key: 'volume',
        title: '音量',
        control: h('div', { className: 'timer-control' },
          h(SliderRoot, {
            className: 'timer-slider',
            value: form.sound_volume,
            minValue: 0,
            maxValue: 1,
            step: 0.05,
            'aria-label': '提示音音量',
            onChange: (next) => { if (typeof next === 'number') updateForm({ sound_volume: next }) },
          }, h(SliderTrack, null, h(SliderFill), h(SliderThumb))),
          h('span', { className: 'timer-value' }, `${Math.round(form.sound_volume * 100)}%`)),
      }) : null,
      form.sound_enabled ? h(SettingsCardRow, {
        key: 'audio',
        title: '音频文件',
        description: '默认使用插件内置提示音，支持 wav / mp3 / ogg / flac',
        stack: true,
        control: h('div', { className: 'timer-audio' },
          h(Input, { variant: 'secondary', className: 'timer-audio__input', readOnly: true, value: form.sound_path || '使用默认提示音', 'aria-label': '提示音文件' }),
          button(form.sound_path ? '更换' : '选择', pickSound, { variant: 'secondary' }),
          form.sound_path ? button('恢复默认', () => updateForm({ sound_path: '' }), { variant: 'tertiary' }) : null,
          button('预览', playPreview, { variant: 'tertiary' })),
      }) : null,
      h('div', { className: 'timer-editor__foot' },
        button('取消', closeEditor, { variant: 'secondary' }),
        button(creating ? '创建' : '保存', saveEditor, { variant: 'primary' })))
  }
  const deleteRule = deleteId ? settings.rules.find((r) => r.id === deleteId) : null
  return h('div', { className: 'timer-settings', 'aria-busy': loading },
    h('div', { className: 'timer-settings__head' },
      h('div', { className: 'timer-settings__heading-row' },
        h('h2', { className: 'timer-settings__heading' }, '提醒列表'),
        h(Chip, { size: 'sm', variant: 'soft', color: 'default' }, String(rules.length))),
      h('div', { className: 'timer-settings__actions' },
        saving ? h('span', { className: 'timer-settings__saving', role: 'status' }, '保存中…') : null,
        button('新建提醒', openCreate, { variant: 'primary', isDisabled: loading || !!loadError || creating || rules.length >= MAX_RULES }))),
    loadError ? h(AlertRoot, { status: 'danger', role: 'alert' },
      h(AlertIndicator),
      h(AlertContent, null, h(AlertDescription, null, loadError)),
      button('重试', () => setAttempt((n) => n + 1), { variant: 'secondary' })) : null,
    h('div', { className: 'timer-settings__list' },
      creating ? h(CardRoot, { className: 'timer-rule is-editing' },
        h(CardHeader, { className: 'timer-rule__head' },
          h('div', { className: 'timer-rule__title-row' },
            h('h3', { className: 'timer-rule__title' }, '新建提醒'))),
        h(CardContent, { className: 'timer-rule__content' }, renderEditor())) : null,
      loading ? h('p', { className: 'timer-settings__empty' }, '加载中…') : rules.length === 0 ? h('p', { className: 'timer-settings__empty' }, '暂无提醒') : rules.map((rule) => {
        const editing = editingId === rule.id
        const meta = ruleMetaParts(rule)
        return h(CardRoot, { key: rule.id, variant: rule.enabled ? 'default' : 'secondary', className: `timer-rule${rule.enabled ? '' : ' is-off'}${editing ? ' is-editing' : ''}` },
          h(CardHeader, { className: 'timer-rule__head' },
            h('div', { className: 'timer-rule__title-row' },
              h('h3', { className: 'timer-rule__title' }, rule.title || '定时提醒'),
              !editing ? h(React.Fragment, null,
                tag(meta.schedule.label, meta.schedule.kind === 'daily' ? 'warning' : 'default'),
                tag(meta.stay),
                meta.restReset ? tag('休息重置', 'success') : null) : null),
            h('div', { className: 'timer-rule__actions' },
              editing ? button('收起', closeEditor, { variant: 'tertiary' }) : h(React.Fragment, null,
                button(testingId === rule.id ? '发送中…' : '测试', () => void sendTest(rule), { variant: 'secondary', isDisabled: !!testingId || creating }),
                button('编辑', () => openEdit(rule), { variant: 'tertiary', isDisabled: creating }),
                !rule.builtin && !isEyeRule(rule) ? button('删除', () => setDeleteId(rule.id), { variant: 'danger-soft', isDisabled: creating }) : null),
              switchControl(!!rule.enabled, (v) => patch((next) => { const target = next.rules.find((r) => r.id === rule.id); if (target) target.enabled = v }), `启用 ${rule.title || '定时提醒'}`, editing || creating))),
          h(CardContent, { className: 'timer-rule__content' },
            editing ? renderEditor() : rule.enabled && rule.body ? h('p', { className: 'timer-rule__body' }, rule.body) : null))
      })),
    h(SettingsCard, {
      title: '运行日志',
      description: '记录测试发送、预览与保存错误，仅保留本次打开设置页后的最近 50 条。',
    }, h('div', { className: 'timer-logs' },
      logs.length ? h('div', { className: 'timer-logs__bar' },
        h('span', { className: 'timer-logs__title' }, `共 ${logs.length} 条`),
        button('清空', () => setLogs([]), { variant: 'tertiary' })) : null,
      h('div', { className: 'timer-log-list', role: 'log' },
        logs.length
          ? logs.map((entry) => h('div', { key: entry.id, className: `timer-log-item is-${entry.type}` },
              h('span', { className: 'timer-log-time' }, entry.time),
              h('span', { className: 'timer-log-text' }, entry.text)))
          : h('span', { className: 'timer-log-empty' }, '暂无日志')))),
    h(AlertDialogBackdrop, {
      isOpen: !!deleteRule,
      onOpenChange: (open) => { if (!open) setDeleteId(null) },
    }, deleteRule ? h(AlertDialogContainer, null,
      h(AlertDialogDialog, null,
        h(AlertDialogCloseTrigger),
        h(AlertDialogHeader, null,
          h(AlertDialogIcon, { status: 'danger' }),
          h(AlertDialogHeading, null, '删除提醒')),
        h(AlertDialogBody, null, h('p', { className: 'timer-confirm-desc' }, `确认删除「${deleteRule.title || '定时提醒'}」？此操作不可撤销。`)),
        h(AlertDialogFooter, null,
          h(Button, { slot: 'close', size: 'sm', variant: 'secondary', onClick: () => setDeleteId(null) }, '取消'),
          h(Button, { slot: 'close', size: 'sm', variant: 'danger', onClick: () => removeRule(deleteRule.id) }, '删除')))) : null))
}
