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
  Toast, ToastQueue, ToggleButton, ToggleButtonGroup, ToggleButtonGroupSeparator,
} = HeroUI
if (typeof h !== 'function' || !Button || !CardRoot || !Chip || !Input || !NumberFieldRoot
  || !SwitchRoot || !SliderRoot || !TextArea || !ToggleButtonGroup || !AlertRoot || !AlertDialogBackdrop || !Toast?.Provider || !ToastQueue) {
  throw new Error('Catrace React/HeroUI runtime missing')
}
if (!SettingsCard || !SettingsCardRow) throw new Error('Catrace settings UI runtime missing')
const feedbackQueue = new ToastQueue({ maxVisibleToasts: 3 })
const MAX_RULES = 20
const MAX_DAILY_TIMES = 8
const MIN_INTERVAL = 1
const MAX_INTERVAL = 24 * 60
const MIN_CARD_SEC = 3
const MAX_CARD_SEC = 600
const DEFAULT_CARD_SEC = 8
const CSS = `
.timer-settings{width:100%;min-width:0;display:flex;flex-direction:column;gap:1.25rem;font-family:var(--ct-font-sans),'Microsoft YaHei','PingFang SC','Noto Sans CJK SC',sans-serif}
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
.timer-rule__title{margin:0;font-size:.875rem;font-weight:600;line-height:1.4;overflow-wrap:anywhere}
.timer-rule__status{margin:0;font-size:.75rem;line-height:1.5;color:var(--ct-text-muted);font-variant-numeric:tabular-nums}
.timer-rule__actions{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap}
.timer-rule__content{min-width:0}
.timer-rule__body{margin:0;font-size:.8125rem;line-height:1.5;color:var(--ct-text-muted);white-space:pre-wrap;overflow-wrap:anywhere}
.timer-editor{display:flex;flex-direction:column;gap:.875rem;padding-top:.75rem;border-top:1px solid var(--ct-border);min-width:0}
.timer-editor__foot{display:flex;justify-content:flex-end;gap:.5rem;padding-top:.25rem}
.timer-control{display:flex;align-items:center;justify-content:flex-end;gap:.5rem;flex-wrap:wrap;min-width:0}
.timer-chips{display:flex;align-items:center;gap:.375rem;flex-wrap:wrap;min-width:0}
.timer-clock{width:8rem;max-width:100%;font-variant-numeric:tabular-nums}
.timer-once{max-width:100%;font-variant-numeric:tabular-nums}
.timer-chip-remove{width:1rem;height:1rem;min-width:1rem;min-height:1rem;margin:0;padding:0;border-radius:1rem;color:inherit;line-height:1}
.timer-chip-remove:hover{background:var(--ct-surface-2);color:var(--ct-text)}
.timer-unit{font-size:.75rem;color:var(--ct-text-muted);white-space:nowrap}
.timer-num{width:9rem;max-width:100%}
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
.timer-log-list{max-height:8.5rem;overflow:auto;display:flex;flex-direction:column}
.timer-log-item{display:flex;gap:.5rem;font-size:.75rem;line-height:1.5;padding:.375rem 0;border-top:1px solid var(--ct-border)}
.timer-log-item:first-child{border-top:0}
.timer-log-time{flex-shrink:0;color:var(--ct-text-muted);font-family:Consolas,var(--ct-font-mono),monospace;font-variant-numeric:tabular-nums slashed-zero}
.timer-log-text{overflow-wrap:anywhere;flex:1}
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
  return ['fixed', 'daily', 'once'].includes(mode) ? mode : 'interval'
}

function dateInputValue(seconds) {
  if (!seconds) return ''
  const date = new Date(seconds * 1000)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

function inWindow(time, start, end) {
  if (!start || !end) return true
  return start < end ? time >= start && time < end : time >= start || time < end
}

function scheduleKey(rule) {
  return JSON.stringify([rule.mode, rule.interval_minutes, rule.daily_times, rule.once_at, rule.wait_active,
    rule.reset_on_rest, rule.weekdays_only, rule.start_time, rule.end_time, rule.sticky])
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
    started_at: 0,
    once_at: 0,
    weekdays_only: false,
    start_time: '',
    end_time: '',
    wait_active: false,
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
      const mode = eye ? EYE_FIXED.mode : normalizeMode(r.mode)
      const windowed = mode !== 'once' && r.start_time && r.end_time
      return {
        id: eye ? BUILTIN_EYE_ID : r.id || newRuleId(),
        enabled: r.enabled !== false,
        title: eye ? EYE_FIXED.title : r.title || '',
        body: r.body || '',
        mode,
        started_at: Number(r.started_at) || 0,
        once_at: mode === 'once' ? Number(r.once_at) || 0 : 0,
        weekdays_only: mode !== 'once' && !!r.weekdays_only,
        start_time: windowed ? normalizeHhmm(r.start_time) || '' : '',
        end_time: windowed ? normalizeHhmm(r.end_time) || '' : '',
        wait_active: mode === 'daily' && !!r.wait_active,
        interval_minutes: clamp(
          eye ? (r.interval_minutes || EYE_FIXED.interval_minutes) : (r.interval_minutes || 60),
          MIN_INTERVAL,
          MAX_INTERVAL,
        ),
        reset_on_rest: eye || (mode === 'interval' && !!r.reset_on_rest),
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

function reminderActions(locale) {
  const chinese = isZh(locale)
  return [
    ...[1, 5, 10, 15, 30].map(minutes => ({ id: `snooze_${minutes}`, label: chinese ? `${minutes} 分钟后` : `In ${minutes} min` })),
    { id: 'ack', label: chinese ? '知道了' : 'Got it' },
    { id: 'dismiss', label: chinese ? '忽略' : 'Dismiss' },
  ]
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
  const am = a.mode === 'once' ? 2 : a.mode === 'daily' ? 1 : 0
  const bm = b.mode === 'once' ? 2 : b.mode === 'daily' ? 1 : 0
  if (am !== bm) return am - bm
  if (am === 2) return a.once_at - b.once_at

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
  if (rule.mode === 'once') {
    schedule = { kind: 'once', label: `一次 · ${dateInputValue(rule.once_at).replace('T', ' ')}` }
  } else if (rule.mode !== 'daily') {
    schedule = { kind: rule.mode, label: `${rule.mode === 'fixed' ? '每隔' : '活跃满'} ${rule.interval_minutes} 分钟` }
  } else if (rule.daily_times && rule.daily_times.length) {
    schedule = {
      kind: 'daily',
      label: rule.daily_times.length > 2 ? `定点 ${rule.daily_times.length} 次` : `定点 ${rule.daily_times.join('、')}`,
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

function ruleStatus(rule, state) {
  if (!state || state.started_at !== rule.started_at || state.mode !== rule.mode) return '等待调度同步（约 1 分钟内）'
  if (state.status === 'error') return '发送失败，将重试'
  if (state.status === 'pending') return '等待处理当前提醒'
  if (state.status === 'done') return '已触发，不再重复'
  if (state.status === 'waiting') return '等待恢复活跃后提醒'
  if (state.status === 'unknown') return '暂时无法获取活跃记录'
  if (state.next_at) {
    const now = Date.now() / 1000
    const stamp = dateInputValue(state.next_at)
    const time = stamp.slice(0, 10) === dateInputValue(now).slice(0, 10) ? stamp.slice(11) : stamp.slice(5).replace('T', ' ')
    const reason = state.status === 'outside' ? '不在生效时段' : state.snooze_until ? '稍后提醒' : '下次提醒'
    const minutes = Math.ceil((state.next_at - now) / 60)
    return `${reason} · ${time} · ${minutes > 0 ? `还有 ${minutes} 分钟` : '即将检查'}`
  }
  if (rule.mode !== 'interval') return '等待调度同步'
  const count = Math.min(state.active_minutes, rule.interval_minutes)
  return `${state.status === 'idle' ? '空闲暂停 · ' : ''}已累计活跃 ${count} 分钟 · 还剩 ${rule.interval_minutes - count} 分钟`
}

function historyResult(result) {
  if (result.startsWith('snooze_')) return `推迟 ${result.slice(7)} 分钟`
  return { ack: '已确认', dismiss: '已忽略', pending: '待处理', unconfirmed: '未确认' }[result]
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
  const [draftTime, setDraftTime] = useState('09:00')
  const [runtime, setRuntime] = useState({})
  const [windowed, setWindowed] = useState(false)
  const [deleteId, setDeleteId] = useState(null)
  const latest = useRef(settings)
  const pending = useRef(null)
  const timer = useRef(null)
  const queue = useRef(Promise.resolve())
  const mounted = useRef(false)
  const testing = useRef(false)
  const notify = (title) => {
    if (mounted.current) feedbackQueue.add({ title, variant: 'danger' })
  }
  const persist = (snapshot) => {
    if (mounted.current) setSaving(true)
    // The host owns enabled. A pending form save must never re-enable a plugin being stopped.
    const { enabled: _enabled, ...portable } = portableSettings(snapshot)
    const result = queue.current.catch(() => {}).then(() => plugin.config.set(portable))
    queue.current = result
    void result.catch((error) => notify(`保存失败：${String(error)}`)).finally(() => {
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
    let disposed = false
    let timeout
    async function refresh() {
      try {
        const snapshot = await plugin.storage.get('runtime')
        if (!disposed) setRuntime(snapshot || {})
      } catch {
        if (!disposed) setRuntime(null)
      }
      if (!disposed) timeout = setTimeout(refresh, 5000)
    }
    void refresh()
    return () => { disposed = true; clearTimeout(timeout) }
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
    }).catch((error) => { if (alive) setLoadError(`加载失败：${String(error)}`) }).finally(() => { if (alive) setLoading(false) })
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
  const openCreate = () => {
    if (latest.current.rules.length >= MAX_RULES) return notify(`最多 ${MAX_RULES} 条提醒`)
    setEditingId('__new__')
    setForm(createRule({ interval_minutes: 20 }))
    setDraftTime('09:00')
    setWindowed(false)
    setDeleteId(null)
  }
  const openEdit = (rule) => {
    const next = { ...rule, daily_times: [...(rule.daily_times || [])] }
    if (isEyeRule(next)) applyEyeFixed(next)
    setForm(next)
    setEditingId(rule.id)
    setDraftTime('09:00')
    setWindowed(!!next.start_time && !!next.end_time)
    setDeleteId(null)
  }
  const closeEditor = () => setEditingId(null)
  const addDailyTime = () => {
    const time = normalizeHhmm(draftTime)
    if (!time) return notify('请填写完整时间')
    if (form.daily_times.includes(time)) return notify('时间点已存在')
    if (form.daily_times.length >= MAX_DAILY_TIMES) return notify(`最多 ${MAX_DAILY_TIMES} 个时间点`)
    updateForm({ daily_times: [...form.daily_times, time].sort() })
  }
  const saveEditor = () => {
    const existing = latest.current.rules.find((r) => r.id === editingId)
    const eye = isEyeRule(existing)
    if (form.mode === 'daily' && !form.daily_times.length) return notify('请至少添加一个时间点')
    if (form.mode === 'once' && !(form.once_at > Date.now() / 1000)) return notify('请选择未来的提醒时间')
    if (form.mode !== 'once' && windowed) {
      if (!form.start_time || !form.end_time || form.start_time === form.end_time) return notify('请设置不同的开始和结束时间')
      if (form.mode === 'daily' && form.daily_times.some(time => !inWindow(time, form.start_time, form.end_time))) return notify('定点时间需要在生效时段内')
    }
    if (creating && latest.current.rules.length >= MAX_RULES) return notify(`最多 ${MAX_RULES} 条提醒`)
    const rule = portableSettings({ rules: [{ ...form,
      id: existing?.id || form.id, enabled: existing ? existing.enabled : true,
      title: eye ? EYE_FIXED.title : form.title.trim() || '定时提醒',
      body: existing ? form.body.trim() : form.body.trim() || '该处理这件事了。',
      start_time: windowed ? form.start_time : '', end_time: windowed ? form.end_time : '',
    }] }).rules[0]
    if (eye) applyEyeFixed(rule)
    if (!existing || scheduleKey(rule) !== scheduleKey(existing)) rule.started_at = Math.floor(Date.now() / 1000)
    patch((next) => {
      if (existing) next.rules = next.rules.map((r) => r.id === existing.id ? rule : r)
      else next.rules.unshift(rule)
    })
    closeEditor()
  }
  const removeRule = (id) => {
    const rule = latest.current.rules.find((r) => r.id === id)
    if (!rule || rule.builtin || isEyeRule(rule)) return notify('内置提醒不可删除')
    patch((next) => { next.rules = next.rules.filter((r) => r.id !== id) })
    setDeleteId(null)
  }
  const playSound = async (rule) => {
    const dir = await plugin.path.getPluginDir()
    return plugin.audio.play(rule.sound_path?.trim() || `${dir}/assets/notify.wav`, { volume: clamp(rule.sound_volume, 0, 1) })
  }
  const playPreview = async () => {
    try { await playSound(form) }
    catch (error) { notify(`预览失败：${String(error)}`) }
  }
  const pickSound = async () => {
    const editor = editingId
    try {
      const path = await plugin.dialog.showOpenDialog({ filters: [{ name: 'Audio', extensions: ['wav', 'mp3', 'ogg', 'flac'] }, { name: 'All', extensions: ['*'] }] })
      if (mounted.current && path) {
        // File dialogs are modal; only apply to the editor that initiated the request.
        setForm((old) => old.id === form.id && editor ? { ...old, sound_path: Array.isArray(path) ? path[0] : path } : old)
      }
    } catch (error) { notify(`选择文件失败：${String(error)}`) }
  }
  const sendTest = async (rule) => {
    if (testing.current) return
    testing.current = true
    setTestingId(rule.id)
    try {
      if (rule.sound_enabled) {
        try { await playSound(rule) } catch (error) { notify(`测试提示音失败：${String(error)}`) }
      }
      const locale = await getLocale()
      await plugin.events.publish({
        eventType: 'reminder.timer.due', kind: 'timer', level: 'info',
        title: rule.title.trim() || defaultTitle(locale), body: rule.body.trim() || defaultBody(locale), sticky: !!rule.sticky,
        actions: reminderActions(locale),
        payload: { rule_id: rule.id, preview: true, locale, mode: rule.mode, sticky: !!rule.sticky,
          auto_hide_ms: rule.sticky ? 0 : rule.card_duration_sec * 1000, card_duration_sec: rule.card_duration_sec, accent_color: rule.accent_color },
        dedupeKey: `reminder.timer.preview:${rule.id}`,
      })
    } catch (error) { notify(`发送失败：${String(error)}`) }
    finally { testing.current = false; if (mounted.current) setTestingId(null) }
  }
  const rules = useMemo(() => [...settings.rules].sort(compareRules), [settings.rules])
  const creating = editingId === '__new__'
  const button = (text, onClick, options = {}) => h(Button, { size: 'sm', variant: 'secondary', onClick, ...options }, text)
  const numberField = (value, onChange, min, max, label) => h(NumberFieldRoot, {
    className: 'timer-num',
    value,
    minValue: min,
    maxValue: max,
    step: 1,
    formatOptions: { useGrouping: false },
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
  const modeSegments = () => h(ToggleButtonGroup, {
    size: 'sm',
    selectionMode: 'single',
    disallowEmptySelection: true,
    selectedKeys: [form.mode],
    'aria-label': '提醒方式',
    onSelectionChange: (keys) => {
      const [next] = keys
      if (next) updateForm({ mode: next })
    },
  },
    h(ToggleButton, { id: 'interval' }, '活跃间隔'),
    h(ToggleButton, { id: 'fixed' }, h(ToggleButtonGroupSeparator), '固定间隔'),
    h(ToggleButton, { id: 'daily' }, h(ToggleButtonGroupSeparator), '每日定点'),
    h(ToggleButton, { id: 'once' }, h(ToggleButtonGroupSeparator), '一次性'))
  const timeField = (label, value, onChange) => h(Input, {
    type: 'time', className: 'timer-clock', 'aria-label': label, value,
    onChange: event => onChange(event.target.value),
  })
  const renderEditor = () => {
    const eye = isEyeRule(form)
    const active = form.mode === 'interval'
    const once = form.mode === 'once'
    return h('div', { className: 'timer-editor' },
      !eye ? h(SettingsCardRow, {
        key: 'title',
        title: '标题',
        stack: true,
        control: h(Input, { className: 'timer-input', value: form.title, placeholder: '例如：喝水提醒', 'aria-label': '标题', onChange: (event) => updateForm({ title: event.target.value }) }),
      }) : null,
      h(SettingsCardRow, {
        key: 'body',
        title: '正文',
        stack: true,
        control: h(TextArea, { className: 'timer-input', rows: 2, value: form.body, placeholder: '远眺一下，放松眼睛。', 'aria-label': '正文', onChange: (event) => updateForm({ body: event.target.value }) }),
      }),
      !eye ? h(SettingsCardRow, {
        key: 'mode',
        title: '提醒方式',
        control: modeSegments(),
      }) : null,
      active || form.mode === 'fixed' ? h(SettingsCardRow, {
        title: active ? '活跃间隔' : '固定间隔',
        description: active ? '只累计活跃分钟，空闲时暂停' : '按实际经过的时间计时，空闲时也会提醒',
        control: h('div', { className: 'timer-control' },
          numberField(form.interval_minutes, minutes => updateForm({ interval_minutes: minutes }), MIN_INTERVAL, MAX_INTERVAL, '间隔分钟'),
          h('span', { className: 'timer-unit' }, '分钟')),
      }) : null,
      active ? h(SettingsCardRow, {
        title: '休息后重置',
        description: '连续空闲达到「久坐提醒」设置的休息时长后，清零已累计的分钟数',
        control: switchControl(eye || form.reset_on_rest, checked => updateForm({ reset_on_rest: checked }), '休息后重置', eye),
      }) : null,
      once ? h(SettingsCardRow, {
        title: '提醒时间', description: '仅提醒一次，错过时在下次启动后补发',
        control: h(Input, { type: 'datetime-local', className: 'timer-once', 'aria-label': '提醒时间',
          value: dateInputValue(form.once_at), min: dateInputValue(Date.now() / 1000 + 60),
          onChange: event => updateForm({ once_at: Date.parse(event.target.value) / 1000 || 0 }),
        }),
      }) : null,
      form.mode === 'daily' ? h(React.Fragment, null,
        h(SettingsCardRow, {
          title: '每日时间', description: `最多添加 ${MAX_DAILY_TIMES} 个时间点`,
          control: h('div', { className: 'timer-control', onKeyDown: event => {
            if (event.key === 'Enter' && event.target.tagName === 'INPUT') { event.preventDefault(); addDailyTime() }
          } }, timeField('每日时间', draftTime, setDraftTime),
          button('添加', addDailyTime, { isDisabled: !draftTime || form.daily_times.length >= MAX_DAILY_TIMES })),
        }, form.daily_times.length ? h('div', { className: 'timer-chips' }, form.daily_times.map(timeChip)) : null),
        h(SettingsCardRow, {
          title: '回来后提醒', description: '空闲时暂缓，当天恢复活跃后合并补发一次',
          control: switchControl(form.wait_active, checked => updateForm({ wait_active: checked }), '回来后提醒'),
        })) : null,
      !once ? h(React.Fragment, null,
        h(SettingsCardRow, {
          title: '仅工作日', description: '周一至周五，不含节假日调休规则',
          control: switchControl(form.weekdays_only, checked => updateForm({ weekdays_only: checked }), '仅工作日'),
        }),
        h(SettingsCardRow, {
          title: '限定时段', description: windowed ? '含开始时间，不含结束时间；跨夜按开始日计算' : '默认全天生效',
          control: switchControl(windowed, checked => {
            setWindowed(checked)
            if (checked && !form.start_time) updateForm({ start_time: '09:00', end_time: '18:00' })
          }, '限定时段'),
        }, windowed ? h('div', { className: 'timer-control' },
          timeField('开始时间', form.start_time, value => updateForm({ start_time: value })),
          h('span', { className: 'timer-unit' }, '至'),
          timeField('结束时间', form.end_time, value => updateForm({ end_time: value }))) : null)) : null,
      h(SettingsCardRow, {
        key: 'sticky',
        title: '卡片常驻',
        description: '手动处理前保留卡片，同一条提醒不重复弹出',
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
          h(Input, { className: 'timer-audio__input', readOnly: true, value: form.sound_path || '使用默认提示音', 'aria-label': '提示音文件' }),
          button(form.sound_path ? '更换' : '选择', pickSound, { variant: 'secondary' }),
          form.sound_path ? button('恢复默认', () => updateForm({ sound_path: '' }), { variant: 'tertiary' }) : null,
          button('预览', playPreview, { variant: 'tertiary' })),
      }) : null,
      h('div', { className: 'timer-editor__foot' },
        button('取消', closeEditor, { variant: 'secondary' }),
        button(creating ? '创建' : '保存', saveEditor, { variant: 'primary' })))
  }
  const deleteRule = deleteId ? settings.rules.find((r) => r.id === deleteId) : null
  const history = runtime?.__history || []
  return h('div', { className: 'timer-settings', 'aria-busy': loading },
    h(Toast.Provider, { placement: 'top', queue: feedbackQueue }),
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
                rule.weekdays_only ? tag('周一至周五') : null,
                rule.start_time ? tag(`${rule.start_time}–${rule.end_time}`) : null,
                tag(meta.stay),
                meta.restReset ? tag('休息重置', 'success') : null) : null),
            h('div', { className: 'timer-rule__actions' },
              editing ? button('收起', closeEditor, { variant: 'tertiary' }) : h(React.Fragment, null,
                button(testingId === rule.id ? '发送中…' : '测试', () => void sendTest(rule), { variant: 'tertiary', isDisabled: !!testingId || creating }),
                button('编辑', () => openEdit(rule), { variant: 'tertiary', isDisabled: creating }),
                !rule.builtin && !isEyeRule(rule) ? button('删除', () => setDeleteId(rule.id), { variant: 'danger-soft', isDisabled: creating }) : null),
              switchControl(!!rule.enabled, checked => {
                if (checked && rule.mode === 'once' && rule.once_at <= Date.now() / 1000) return notify('请先编辑提醒，选择未来的时间')
                patch(next => {
                  const target = next.rules.find(item => item.id === rule.id)
                  target.enabled = checked
                  if (checked) target.started_at = Math.floor(Date.now() / 1000)
                })
              }, `启用 ${rule.title || '定时提醒'}`, editing || creating))),
          editing || rule.enabled ? h(CardContent, { className: 'timer-rule__content' },
            editing ? renderEditor() : h(React.Fragment, null,
              rule.body ? h('p', { className: 'timer-rule__body' }, rule.body) : null,
              h('p', { className: 'timer-rule__status' }, runtime ? ruleStatus(rule, runtime[rule.id]) : '暂时无法读取运行状态'))) : null)
      })),
    h(SettingsCard, {
      title: '提醒历史',
      description: '仅保留最近 50 条正式提醒，测试通知不计入历史。',
    }, h('div', { className: 'timer-logs' },
      h('div', { className: 'timer-log-list', role: 'log' },
        history.length
          ? history.map(entry => h('div', { key: entry.id, className: 'timer-log-item' },
              h('span', { className: 'timer-log-time' }, dateInputValue(entry.at).slice(5).replace('T', ' ')),
              h('span', { className: 'timer-log-text' }, entry.title),
              h('span', { className: 'timer-unit' }, historyResult(entry.result))))
          : h('span', { className: 'timer-log-empty' }, runtime ? '暂无提醒记录' : '暂时无法读取提醒历史')))),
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
