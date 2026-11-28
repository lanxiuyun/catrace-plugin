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
.db-set .db-chip {
  display:inline-flex; align-items:center; gap:.375rem;
  padding:.25rem .625rem; border-radius:999rem;
  border:1px solid var(--ct-border); background:var(--ct-surface-2);
  font-size:.75rem; color:var(--ct-text); cursor:pointer; user-select:none;
}
.db-set .db-chip:hover { border-color:var(--ct-accent); }
.db-set .db-chip.is-muted { border-style:dashed; color:var(--ct-text-subtle); text-decoration:line-through; }
.db-set .db-chip.is-low { color:var(--ct-warning-strong); border-color:var(--ct-warning); }
.db-set .db-chip.is-critical { color:var(--ct-error-strong); border-color:var(--ct-error); }
`
const DEFAULTS = { threshold: 20, critical: 10, intervalMinutes: 10, mutedDevices: [] }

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

export default function DeviceBatterySettings() {
  const [config, setConfig] = useState(() => ({ ...DEFAULTS, mutedDevices: [] }))
  const configRef = useRef(config)
  const [devices, setDevices] = useState([])
  const [detectBusy, setDetectBusy] = useState(false)
  const [detectError, setDetectError] = useState('')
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
        const loaded = { ...DEFAULTS, ...raw, mutedDevices: Array.isArray(raw.mutedDevices) ? [...raw.mutedDevices] : [] }
        configRef.current = loaded
        setConfig(loaded)
      } catch (error) {
        if (!aborted) notify(`读取配置失败：${errorText(error)}`, true)
      }
      setReady(true)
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
        const rows = (Array.isArray(reply?.devices) ? reply.devices : []).filter((d) => d && d.battery != null)
        setDevices(rows)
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
        `低于 ${config.critical}% 时以更强的方式提醒`),
    ]),
    section('检测频率', '后台定期读取设备电量；检测本身不打扰你。', [
      row('轮询间隔（分钟）', numberField({ value: config.intervalMinutes, min: 1, max: 120, step: 1, label: '轮询间隔', isDisabled: !ready, onChange: setIntervalMinutes })),
    ]),
    section('设备', '点「立即检测」查看当前在线设备的电量；点击设备可静音或恢复提醒。', [
      row('立即检测', h(Button, { size: 'sm', variant: 'tertiary', isDisabled: detectBusy, onClick: () => void detect() },
        detectBusy ? '检测中…' : '立即检测')),
      row('预览提醒', h(Button, { size: 'sm', variant: 'tertiary', isDisabled: !ready, onClick: () => void requestSidecar('test').catch((error) => notify(errorText(error), true)) },
        '弹一张测试卡')),
      detectError ? h('p', { className: 'section-note is-error' }, detectError) : null,
      devices.length ? h('div', { className: 'preview-row' },
        ...devices.map((d) => {
          const muted = config.mutedDevices.includes(d.id)
          const charging = d.charging === true
          const classes = ['db-chip', muted ? 'is-muted' : '', muted || charging ? '' : batteryClass(d.battery, config)].filter(Boolean).join(' ')
          return h('span', {
            key: d.id,
            className: classes,
            title: muted ? '点击恢复提醒' : charging ? '充电中，暂不提醒' : '点击静音这台设备',
            onClick: () => toggleMute(d.id),
          }, `${d.name} ${d.battery}%${charging ? ' · 充电中' : ''}`)
        })) : null,
    ]))
}
export { DeviceBatterySettings as Settings }
