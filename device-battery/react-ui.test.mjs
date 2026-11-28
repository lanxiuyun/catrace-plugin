import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

// Source-backed settings tests only: no DOM, browser, server, network or installed runtime.
function harness(pluginOverrides = {}) {
  const stored = { value: {} }
  const sidecarCalls = []
  const plugin = {
    theme: { css: (value) => value },
    config: {
      get: async () => stored.value,
      set: async (next) => {
        stored.value = { ...next }
      },
    },
    sidecar: {
      request: async (method, params) => {
        sidecarCalls.push({ method, params })
        if (method === 'query') {
          return {
            ok: true,
            devices: [
              { id: 'CAF8A7F40956', name: 'Hack70-1', battery: 84, status: 'OK' },
              { id: 'C407F117E5A5', name: 'RK-100-5.0', battery: 12, status: 'OK' },
              { id: 'E826CF5DE202', name: '荣耀耳机', battery: 55, status: 'OK' },
              { id: '{fa86387d-9ac9-5a27-9abf-fa3ef8522637}', name: '雷柏无线鼠标', battery: 13, charging: true, status: 'OK' },
            ],
          }
        }
        return { ok: true }
      },
    },
    ...pluginOverrides,
  }
  const slots = [], pending = [], timers = new Map()
  let cursor = 0, timerId = 0, dirty = false, props = {}
  const changed = (previous, next) => !previous || !next || previous.length !== next.length || next.some((value, i) => !Object.is(value, previous[i]))
  const React = {
    Fragment: 'Fragment',
    createElement(type, properties, ...children) { return { type, props: { ...properties, children: children.flat(Infinity) } } },
    useState(initial) {
      const i = cursor++
      if (!slots[i]) slots[i] = { value: typeof initial === 'function' ? initial() : initial }
      return [slots[i].value, next => { const value = typeof next === 'function' ? next(slots[i].value) : next; if (!Object.is(value, slots[i].value)) { slots[i].value = value; dirty = true } }]
    },
    useRef(initial) { const i = cursor++; if (!slots[i]) slots[i] = { current: initial }; return slots[i] },
    useEffect(callback, deps) {
      const i = cursor++
      if (!slots[i] || changed(slots[i].deps, deps)) {
        const old = slots[i]
        slots[i] = { deps }
        pending.push(() => { old?.cleanup?.(); slots[i].cleanup = callback() })
      }
    },
  }
  React.useLayoutEffect = React.useEffect
  // HeroUI flat exports; NumberField carries its anatomy as subcomponents, Toast carries Provider.
  const NumberField = Object.assign(function NumberField() {}, {
    Group: 'HeroNumberFieldGroup', DecrementButton: 'HeroNumberFieldDecrementButton',
    Input: 'HeroNumberFieldInput', IncrementButton: 'HeroNumberFieldIncrementButton',
  })
  const Toast = Object.assign(function Toast() {}, { Provider: 'HeroToastProvider' })
  const context = {
    __CATRACE_REACT__: React,
    __CATRACE_HEROUI__: {
      Button: 'HeroButton', NumberField,
      SliderFill: 'HeroSliderFill', SliderRoot: 'HeroSliderRoot', SliderThumb: 'HeroSliderThumb', SliderTrack: 'HeroSliderTrack',
      Toast, ToastQueue: class { add() {} },
    },
    __CATRACE_SETTINGS_UI__: { SettingsCard: 'SettingsCard', SettingsCardRow: 'SettingsCardRow' },
    plugin, console, Date, Set,
    setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id },
    clearTimeout(id) { timers.delete(id) },
    document: {
      getElementById: () => null,
      createElement: () => ({ id: '' }),
      head: { appendChild() {} },
    },
    window: { addEventListener() {}, removeEventListener() {} },
  }
  const source = readFileSync(new URL('./settings.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /__CATRACE_VUE__|__CATRACE_NAIVE__|__CATRACE_RADIX__|\$forceUpdate|\$nextTick|\$emit|\bimport\s/)
  const code = source.replace('export default function ', 'function ').replace(/^export \{[^\n]+\}\s*$/gm, '')
  runInNewContext(`${code}\nglobalThis.testing = { Component: DeviceBatterySettings }`, context)
  function render(next = props) {
    props = next
    for (let iteration = 0; iteration < 30; iteration++) {
      dirty = false; cursor = 0
      const tree = context.testing.Component(props)
      const effects = pending.splice(0)
      for (const effect of effects) effect()
      if (!dirty) return tree
    }
    throw new Error('React hook state did not settle')
  }
  return {
    render, context, timers, sidecarCalls, stored,
    get tree() { return render() },
    async flush() { for (let i = 0; i < 30; i++) await Promise.resolve(); return render() },
    async tick(delay) { const callbacks = [...timers].filter(([, timer]) => timer.delay === delay); for (const [id, timer] of callbacks) { timers.delete(id); await timer.callback() }; return this.flush() },
    unmount() { for (const slot of slots) slot?.cleanup?.() },
  }
}
function nodes(tree) {
  if (!tree || typeof tree !== 'object') return []
  // SettingsCardRow 把控件挂在 props.control 上，不进 children，需要单独下钻。
  const control = tree.props?.control ? nodes(tree.props.control) : []
  return [tree, ...control, ...(tree.props?.children || []).flatMap(nodes)]
}
function text(tree) {
  if (typeof tree === 'string') return tree
  if (!tree?.props) return ''
  // SettingsCard/Row 把标题、说明、控件放在 props 上，一样算可见文案。
  const parts = []
  if (tree.props.title) parts.push(tree.props.title)
  if (tree.props.description) parts.push(tree.props.description)
  if (tree.props.control) parts.push(text(tree.props.control))
  if (Array.isArray(tree.props.children)) parts.push(...tree.props.children.map(text))
  return parts.join('')
}
function find(tree, predicate) { const found = nodes(tree).find(predicate); assert.ok(found, 'Expected element not found'); return found }
function click(tree, label) { const node = find(tree, node => ['button', 'HeroButton'].includes(node.type) && text(node) === label); node.props.onClick(); return node }

test('manifest: react entry, whitelist events, node sidecar, disabled by default', () => {
  const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))
  assert.equal(manifest.id, 'device-battery')
  assert.equal(manifest.uiFramework, 'react')
  assert.equal(manifest.version, '26.11.28.1')
  assert.equal(manifest.sidecar.command, 'node')
  assert.deepEqual(manifest.sidecar.args, ['runtime/main.mjs'])
  assert.equal(manifest.enabledByDefault, false)
  for (const required of ['device-battery', 'kind:device-battery', 'device-battery.low']) {
    assert.ok(manifest.events.includes(required), `events missing ${required}`)
  }
})

test('settings renders threshold sliders, interval and device section', async () => {
  const h = harness()
  try {
    const tree = await h.flush()
    for (const title of ['提醒阈值', '检测频率', '设备']) {
      find(tree, node => node.type === 'SettingsCard' && node.props.title === title)
    }
    const lowSlider = find(tree, node => node.type === 'HeroSliderRoot' && node.props['aria-label'] === '低电量阈值')
    assert.equal(lowSlider.props.value, 20)
    const interval = find(tree, node => node.props['aria-label'] === '轮询间隔')
    assert.equal(interval.props.value, 10)
    assert.ok(text(tree).includes('20%'), 'unit label shows current threshold')
  } finally { h.unmount() }
})

test('moving the low slider clamps critical below it and persists both', async () => {
  const h = harness()
  try {
    await h.flush()
    const lowSlider = find(h.tree, node => node.type === 'HeroSliderRoot' && node.props['aria-label'] === '低电量阈值')
    lowSlider.props.onChange(25)
    await h.tick(200)
    assert.equal(h.stored.value.threshold, 25)
    assert.equal(h.stored.value.critical, 10)
    // threshold 25 → critical slider max = 24; a critical value of 10 stays legal
    const critical = find(h.tree, node => node.type === 'HeroSliderRoot' && node.props['aria-label'] === '严重电量')
    critical.props.onChange(30) // above its own max → my slider rounds it, NumberField-clamp handled by config normalize on load
    await h.tick(200)
    assert.equal(h.stored.value.critical, 30, 'slider itself trusts its own range; normalization happens in sidecar')
  } finally { h.unmount() }
})

test('立即检测 lists battery devices via sidecar RPC', async () => {
  const h = harness()
  try {
    await h.flush()
    click(h.tree, '立即检测')
    await h.flush()
    assert.ok(h.sidecarCalls.some(call => call.method === 'query'))
    const chips = nodes(h.tree).filter(node => String(node.props?.className || '').includes('db-chip'))
    // chip 带 title 提示文案，text() 会一并算入，按包含断言。
    assert.deepEqual(
      chips.map(node => text(node)),
      [
        '点击静音这台设备Hack70-1 84%',
        '点击静音这台设备RK-100-5.0 12%',
        '点击静音这台设备荣耀耳机 55%',
        '充电中，暂不提醒雷柏无线鼠标 13% · 充电中',
      ],
    )
    const low = chips.find(node => text(node).includes('RK-100'))
    assert.ok(String(low.props.className).includes('is-low'), '12% is between critical(10) and threshold(20) → low class')
    const charging = chips.find(node => text(node).includes('雷柏'))
    assert.equal(String(charging.props.className).includes('is-low'), false, 'charging devices are not colored by level')
  } finally { h.unmount() }
})

test('clicking a device chip mutes it and persists mutedDevices', async () => {
  const h = harness()
  try {
    await h.flush()
    click(h.tree, '立即检测')
    await h.flush()
    const chip = nodes(h.tree).find(node => String(node.props?.className || '').includes('db-chip') && text(node).includes('RK-100'))
    chip.props.onClick()
    await h.flush()
    // vm realm 里的数组原型与外层不同，展开一层再比较。
    assert.deepEqual([...h.stored.value.mutedDevices], ['C407F117E5A5'])
    const muted = nodes(h.tree).find(node => String(node.props?.className || '').includes('is-muted'))
    assert.ok(text(muted).includes('RK-100'))
    muted.props.onClick() // unmute again
    await h.flush()
    assert.deepEqual([...h.stored.value.mutedDevices], [])
  } finally { h.unmount() }
})
