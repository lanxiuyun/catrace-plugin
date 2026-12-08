const React = globalThis.__CATRACE_REACT__ || {}
const HeroUI = globalThis.__CATRACE_HEROUI__ || {}
const { SettingsCard, SettingsCardRow } = globalThis.__CATRACE_SETTINGS_UI__ || {}
const { createElement: h, useEffect, useRef, useState } = React
const { Button, NumberField, SliderFill, SliderRoot, SliderThumb, SliderTrack, Toast, ToastQueue } = HeroUI
if (typeof h !== 'function' || !Button || !NumberField || !SliderRoot || !SliderTrack || !SliderFill || !SliderThumb || !Toast?.Provider || !ToastQueue) {
  throw new Error('Catrace React/HeroUI runtime missing')
}
if (!SettingsCard || !SettingsCardRow) throw new Error('Catrace settings UI runtime missing')

const STYLE_ID = 'catrace-plugin-device-battery-settings-css'
const feedbackQueue = new ToastQueue({ maxVisibleToasts: 3 })
const CSS = `
.db-set { width:100%; display:flex; flex-direction:column; gap:1.25rem; }
.db-set .section-note { margin:0; padding:.25rem 0; font-size:.75rem; color:var(--ct-text-muted); line-height:1.5; }
.db-set .section-note.is-error { color:var(--ct-error-strong); }
.db-set .preview-row { display:flex; flex-wrap:wrap; gap:.5rem; }
.db-set .ed-unit { font-size:.75rem; color:var(--ct-text-muted); min-width:2.5rem; text-align:right; font-variant-numeric:tabular-nums; }
.db-set .db-slider { width:8rem; }
.db-set .db-num { width:9rem; }
.db-set .dev-list {
  border: 1px solid var(--ct-border-card);
  border-radius: 0.75rem;
  background: var(--ct-surface);
  overflow: hidden;
}
.db-set .dev-row {
  display: flex; align-items: center; justify-content: space-between; gap: 0.75rem;
  padding: 0.4375rem 0.75rem;
}
.db-set .dev-row + .dev-row { border-top: 1px solid var(--ct-border-card); }
.db-set .dev-row.is-muted .dev-name { text-decoration: line-through; color: var(--ct-text-subtle); }
.db-set .dev-main {
  display: inline-flex; align-items: center; gap: 0.625rem; min-width: 0; flex: 1;
  border: none; background: transparent; padding: 0; margin: 0;
  font: inherit; color: inherit; cursor: pointer; text-align: left;
}
.db-set .dev-name { font-size: 0.8125rem; color: var(--ct-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.db-set .dev-pct { flex-shrink: 0; font-size: 0.75rem; color: var(--ct-text-muted); font-variant-numeric: tabular-nums; }
.db-set .dev-pct.is-low { color: var(--ct-warning-strong); }
.db-set .dev-pct.is-critical { color: var(--ct-error-strong); }
.db-set .dev-kind {
  flex-shrink: 0; display: inline-flex; align-items: center;
  padding: 0.1875rem 0.5rem; border-radius: 999rem;
  border: 1px dashed var(--ct-border); background: transparent;
  font-size: 0.6875rem; color: var(--ct-text-subtle); cursor: pointer; user-select: none;
  font-family: inherit;
}
.db-set .dev-kind:hover { color: var(--ct-text); border-color: var(--ct-accent); }
.db-set .dev-kind svg { display: block; }
.db-set .dev-kind.is-manual { border-style: solid; border-color: var(--ct-accent); color: var(--ct-accent); }
`
const DEFAULTS = { threshold: 20, critical: 10, intervalMinutes: 10, mutedDevices: [], deviceKinds: {} }
/** 缓存超过这个时长视为过期，打开设置页时自动补一次检测。 */
const CACHE_STALE_MS = 3 * 60_000

function formatClock(ms) {
  if (!Number.isFinite(ms)) return ''
  const d = new Date(ms)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}
const KIND_LABELS = { mouse: '鼠标', keyboard: '键盘', headset: '耳机', speaker: '音箱', gamepad: '手柄' }
const KIND_ORDER = ['mouse', 'keyboard', 'headset', 'speaker', 'gamepad']

const strokeAttrs = { stroke: 'currentColor', strokeWidth: '2', strokeLinecap: 'round', strokeLinejoin: 'round' }
function svgIcon(paths, viewBox = '0 0 24 24') {
  return h('svg', { viewBox, fill: 'none', xmlns: 'http://www.w3.org/2000/svg', 'aria-hidden': 'true', width: '0.9375rem', height: '0.9375rem' }, ...paths)
}
const KIND_ICONS = {
  mouse: () => svgIcon([
      h('rect', { x: '5', y: '2', width: '14', height: '20', rx: '7', ...strokeAttrs }),
      h('path', { d: 'M12 6v4', ...strokeAttrs }),
    ]),
  keyboard: () => svgIcon([
      h('path', { d: 'M10 8h.01', ...strokeAttrs }),
      h('path', { d: 'M12 12h.01', ...strokeAttrs }),
      h('path', { d: 'M14 8h.01', ...strokeAttrs }),
      h('path', { d: 'M16 12h.01', ...strokeAttrs }),
      h('path', { d: 'M18 8h.01', ...strokeAttrs }),
      h('path', { d: 'M6 8h.01', ...strokeAttrs }),
      h('path', { d: 'M7 16h10', ...strokeAttrs }),
      h('path', { d: 'M8 12h.01', ...strokeAttrs }),
      h('rect', { width: '20', height: '16', x: '2', y: '4', rx: '2', ...strokeAttrs }),
    ]),
  headset: () => svgIcon([
      h('path', { d: 'M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3', ...strokeAttrs }),
    ]),
  speaker: () => svgIcon([
      h('rect', { width: '16', height: '20', x: '4', y: '2', rx: '2', ...strokeAttrs }),
      h('path', { d: 'M12 6h.01', ...strokeAttrs }),
      h('circle', { cx: '12', cy: '14', r: '4', ...strokeAttrs }),
      h('path', { d: 'M12 14h.01', ...strokeAttrs }),
    ]),
  gamepad: () => svgIcon([
      h('line', { x1: '6', x2: '10', y1: '11', y2: '11', ...strokeAttrs }),
      h('line', { x1: '8', x2: '8', y1: '9', y2: '13', ...strokeAttrs }),
      h('line', { x1: '15', x2: '15.01', y1: '12', y2: '12', ...strokeAttrs }),
      h('line', { x1: '18', x2: '18.01', y1: '10', y2: '10', ...strokeAttrs }),
      h('path', { d: 'M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z', ...strokeAttrs }),
    ]),
  other: () => svgIcon([
      h('path', { d: 'm7 7 10 10-5 5V2l5 5L7 17', ...strokeAttrs }),
    ]),
}

/** 名字 → 类型（与 ui.mjs 的归类一致）。 */
function kindOfName(name) {
  const text = String(name || '').toLowerCase()
  if (/耳机|耳麦|headset|headphone|earbud|airpod/.test(text)) return 'headset'
  if (/音箱|speaker|音响/.test(text)) return 'speaker'
  if (/键盘|keyboard/.test(text)) return 'keyboard'
  if (/鼠标|mouse/.test(text)) return 'mouse'
  if (/手柄|gamepad|controller/.test(text)) return 'gamepad'
  return 'other'
}

function ensureStyles() {
  let el = document.getElementById(STYLE_ID)
  if (!el) {
    el = document.createElement('style')
    el.id = STYLE_ID
    document.head.appendChild(el)
  }
  if (el.textContent !== CSS) el.textContent = plugin.theme.css(CSS)
}
function section(title, desc, children) {
  return h(SettingsCard, { key: title, title, description: desc }, ...children)
}
/** 设置标题 + 右侧控件；说明文字走 description 字体，放在标题下方。 */
function row(title, control, desc) {
  return h(SettingsCardRow, { key: title, title, control, description: desc })
}
/** HeroUI NumberField 复合组件：−/+ 步进与 secondary 灰底由组件 anatomy/variant 提供。 */
function numberField({ value, min, max, step = 1, label, isDisabled, onChange }) {
  return h(
    NumberField,
    {
      className: 'db-num',
      value,
      minValue: min,
      maxValue: max,
      step,
      formatOptions: { useGrouping: false },
      isDisabled,
      'aria-label': label,
      onChange: (next) => {
        if (!Number.isFinite(next)) return
        // 越界值先不落盘：react-aria 会在失焦时把输入夹回 min/max，再走一次 onChange。
        if (next < min || next > max) return
        onChange(Math.round(next))
      },
    },
    h(NumberField.Group, null,
      h(NumberField.DecrementButton, { 'aria-label': '减少' }),
      h(NumberField.Input, null),
      h(NumberField.IncrementButton, { 'aria-label': '增加' })))
}
function slider({ value, min, max, step = 1, label, isDisabled, onChange }) {
  return h('div', { className: 'db-slider-wrap' },
    h(SliderRoot, {
      'aria-label': label,
      className: 'db-slider',
      value,
      minValue: min,
      maxValue: max,
      step,
      isDisabled,
      onChange: (next) => {
        if (typeof next === 'number') onChange(Math.round(next))
      },
    }, h(SliderTrack, null, h(SliderFill), h(SliderThumb))),
    h('span', { className: 'ed-unit' }, `${value}%`))
}

async function requestSidecar(method, params = {}) {
  const reply = await plugin.sidecar.request(method, params)
  if (reply?.ok === false) throw new Error(reply.error || '后台操作失败')
  return reply?.result ?? reply
}

function batteryClass(level, config) {
  if (level == null) return ''
  if (level <= config.critical) return 'is-critical'
  if (level <= config.threshold) return 'is-low'
  return ''
}

function isVisibleDevice(device) {
  return device && (device.battery != null || device.charging === true || (device.connected === true && device.kind === 'keyboard'))
}

export default function DeviceBatterySettings() {
  const [config, setConfig] = useState(() => ({ ...DEFAULTS, mutedDevices: [] }))
  const configRef = useRef(config)
  const [devices, setDevices] = useState([])
  const [detectBusy, setDetectBusy] = useState(false)
  const [detectError, setDetectError] = useState('')
  const [lastPollAt, setLastPollAt] = useState(0)
  const [ready, setReady] = useState(false)
  const alive = useRef(true)
  const saveTimer = useRef(null)
  const dirty = useRef(false)
  const saveQueue = useRef(Promise.resolve())
  const notify = (text, error = false) => {
    if (!alive.current) return
    feedbackQueue.add({
      title: error ? '操作失败' : '操作完成',
      description: text,
      variant: error ? 'danger' : 'default',
    })
  }
  const errorText = (error) => (error instanceof Error ? error.message : String(error))

  function persist() {
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = null
    dirty.current = false
    const snapshot = { ...configRef.current, mutedDevices: [...configRef.current.mutedDevices] }
    const next = saveQueue.current
      .catch(() => {})
      .then(async () => {
        await plugin.config.set(snapshot)
        try {
          await plugin.sidecar.request('setConfig', snapshot)
        } catch (error) {
          notify(`配置已保存，但后台同步失败：${errorText(error)}`, true)
        }
      })
    saveQueue.current = next
    return next.catch((error) => notify(errorText(error), true))
  }
  function update(patch, debounce = 0) {
    const next = { ...configRef.current, ...patch }
    configRef.current = next
    setConfig(next)
    dirty.current = true
    if (saveTimer.current) clearTimeout(saveTimer.current)
    if (debounce) saveTimer.current = setTimeout(() => void persist(), debounce)
    else void persist()
  }

  useEffect(() => {
    alive.current = true
    ensureStyles()
    let aborted = false
    void (async () => {
      try {
        const raw = (await plugin.config.get()) || {}
        if (aborted) return
        const loaded = { ...DEFAULTS, ...raw, mutedDevices: Array.isArray(raw.mutedDevices) ? [...raw.mutedDevices] : [], deviceKinds: raw.deviceKinds && typeof raw.deviceKinds === 'object' ? { ...raw.deviceKinds } : {} }
        configRef.current = loaded
        setConfig(loaded)
      } catch (error) {
        if (!aborted) notify(`读取配置失败：${errorText(error)}`, true)
      }
      setReady(true)
      // 打开页面先用 sidecar 的缓存列表即时呈现，不用每次都手点检测；
      // 缓存过期（超过 3 分钟）才自动补一次。
      try {
        const status = await plugin.sidecar.request('status')
        if (aborted || !alive.current) return
        const cached = (Array.isArray(status?.devices) ? status.devices : []).filter(isVisibleDevice)
        const at = Number(status?.lastPollAt) || 0
        if (cached.length) {
          setDevices(cached)
          setLastPollAt(at)
        }
        if (!cached.length || Date.now() - at > CACHE_STALE_MS) void detect()
      } catch {
        /* sidecar 未就绪：留给用户手点 */
      }
    })()
    return () => {
      alive.current = false
      aborted = true
      if (saveTimer.current) clearTimeout(saveTimer.current)
      if (dirty.current) void persist()
    }
  }, [])

  async function detect() {
    setDetectBusy(true)
    setDetectError('')
    try {
      const reply = await requestSidecar('query')
      if (!alive.current) return
      if (reply?.unsupported) {
        setDevices([])
        setDetectError('当前系统不是 Windows，无法读取设备电量')
      } else {
        const rows = (Array.isArray(reply?.devices) ? reply.devices : []).filter(isVisibleDevice)
        setDevices(rows)
        setLastPollAt(Date.now())
        if (!rows.length) setDetectError('未发现报告电量的蓝牙设备（部分 2.4G 接收器不向系统上报电量）')
      }
    } catch (error) {
      if (alive.current) {
        setDevices([])
        setDetectError(errorText(error))
      }
    } finally {
      if (alive.current) setDetectBusy(false)
    }
  }

  function cycleKind(id) {
    const kinds = configRef.current.deviceKinds
    const current = kinds[id] || ''
    const order = ['', ...KIND_ORDER]
    const at = order.indexOf(current)
    const next = order[(at + 1) % order.length]
    const nextKinds = { ...kinds }
    if (next) nextKinds[id] = next
    else delete nextKinds[id]
    update({ deviceKinds: nextKinds })
  }

  function toggleMute(id) {
    const muted = configRef.current.mutedDevices
    const next = muted.includes(id) ? muted.filter((v) => v !== id) : [...muted, id]
    update({ mutedDevices: next })
  }

  const setThreshold = (value) => {
    const critical = Math.min(configRef.current.critical, Math.max(1, value - 1))
    update({ threshold: value, critical }, 200)
  }
  const setCritical = (value) => update({ critical: value }, 200)
  const setIntervalMinutes = (value) => update({ intervalMinutes: value }, 300)

  return h('div', { className: 'db-set' },
    h(Toast.Provider, { placement: 'top', queue: feedbackQueue }),
    section('提醒阈值', '电量低于阈值时弹出提醒；充电回升后自动复位，不会反复打扰。', [
      row('低电量阈值', slider({ value: config.threshold, min: 5, max: 50, label: '低电量阈值', isDisabled: !ready, onChange: setThreshold })),
      row('严重电量', slider({ value: config.critical, min: 1, max: Math.max(1, config.threshold - 1), label: '严重电量', isDisabled: !ready, onChange: setCritical }),
        `低于 ${config.critical}% 时提醒卡变红并常驻，需手动关闭`),
    ]),
    section('检测频率', '后台定期读取设备电量；检测本身不打扰你。有提醒卡待处理时会常驻盯充电状态（约 2 秒一次），插上充电很快自动收卡。', [
      row('轮询间隔（分钟）', numberField({ value: config.intervalMinutes, min: 1, max: 120, step: 1, label: '轮询间隔', isDisabled: !ready, onChange: setIntervalMinutes })),
    ]),
    section('设备', '当前在线设备的电量；点设备名静音/恢复，点右侧图标切换卡片图标（显示的就是卡片实际用的图标）。', [
      row('立即检测', h(Button, { size: 'sm', variant: 'tertiary', isDisabled: detectBusy, onClick: () => void detect() },
        detectBusy ? '检测中…' : '立即检测')),
      row('预览提醒', h(Button, { size: 'sm', variant: 'tertiary', isDisabled: !ready, onClick: () => void requestSidecar('test').catch((error) => notify(errorText(error), true)) },
        '弹一张测试卡')),
      detectError ? h('p', { className: 'section-note is-error' }, detectError) : null,
      devices.length ? h('div', { key: 'devlist', className: 'dev-list' },
        ...devices.map((d) => {
          const muted = config.mutedDevices.includes(d.id)
          const charging = d.charging === true
          const levelClass = muted || charging ? '' : batteryClass(d.battery, config)
          const manual = config.deviceKinds[d.id]
          const effective = manual || d.kind || kindOfName(d.name)
          const kindLabel = manual ? (KIND_LABELS[manual] || manual) : `自动（${KIND_LABELS[effective] || '其它'}）`
          const Icon = KIND_ICONS[effective] || KIND_ICONS.other
          return h('div', { key: d.id, className: `dev-row${muted ? ' is-muted' : ''}` },
            h('button', { type: 'button', className: 'dev-main', title: muted ? '点击恢复提醒' : '点击静音这台设备', onClick: () => toggleMute(d.id) },
              h('span', { className: 'dev-name', title: d.name }, d.name),
              h('span', { className: `dev-pct ${levelClass}` }, d.battery == null ? (charging ? '充电中' : '已连接 · 未提供电量') : `${d.battery}%${charging ? ' · 充电中' : ''}`)),
            h('button', {
              type: 'button', className: 'dev-kind' + (manual ? ' is-manual' : ''),
              'aria-label': `图标类型: ${kindLabel}，点击切换`,
              title: `卡片图标：${kindLabel}。点击切换（切回自动则按系统类别与名字判断）`,
              onClick: () => cycleKind(d.id),
            }, Icon()))
        })) : null,
      devices.length && devices.some(d => config.deviceKinds[d.id]) ? h('p', { key: 'devnote', className: 'section-note' }, '手动指定的图标会一直生效，直到切回「自动」。') : null,
      devices.length && lastPollAt ? h('p', { className: 'section-note' }, `上次检测 ${formatClock(lastPollAt)}（后台每 ${config.intervalMinutes} 分钟自动更新）`) : null,
    ]))
}
export { DeviceBatterySettings as Settings }
