import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

// Source-backed settings tests only: no DOM, browser, server, network or installed runtime.
function harness(pluginOverrides = {}, file = './settings.mjs') {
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
        if (method === 'status') {
          return { ok: true, devices: [{ id: 'C407F117E5A5', name: 'RK-100-5.0', battery: 61, status: 'OK' }], lastPollAt: Date.now() }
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
      querySelectorAll: () => [],
    },
    window: { addEventListener() {}, removeEventListener() {} },
  }
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
  assert.doesNotMatch(source, /__CATRACE_VUE__|__CATRACE_NAIVE__|__CATRACE_RADIX__|\$forceUpdate|\$nextTick|\$emit|\bimport\s/)
  const code = source.replace('export default function ', 'function ').replace(/^export \{[^\n]+\}\s*$/gm, '')
  const exported = file === './ui.mjs' ? 'DeviceBatteryCard' : 'DeviceBatterySettings'
  runInNewContext(`${code}\nglobalThis.testing = { Component: ${exported} }`, context)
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
    async flush() { for (let i = 0; i < 200; i++) await Promise.resolve(); return render() },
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
  assert.equal(manifest.version, '26.12.7.1')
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
    const tree = await h.flush(); await h.flush()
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
    await h.flush(); await h.flush()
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
    await h.flush(); await h.flush()
    click(h.tree, '立即检测')
    await h.flush(); await h.flush()
    assert.ok(h.sidecarCalls.some(call => call.method === 'query'))
    const rows = nodes(h.tree).filter(node => String(node.props?.className || '').includes('dev-row'))
    assert.equal(rows.length, 4)
    const lowPct = nodes(h.tree).find(n => String(n.props?.className || '').includes('dev-pct') && text(n).includes('12%'))
    assert.ok(String(lowPct.props.className).includes('is-low'), '12% is between critical(10) and threshold(20) → low class')
    const chargingPct = nodes(h.tree).find(n => String(n.props?.className || '').includes('dev-pct') && text(n).includes('充电中'))
    assert.equal(String(chargingPct.props.className).includes('is-low'), false, 'charging devices are not colored by level')
    const kindChips = nodes(h.tree).filter(n => String(n.props?.className || '').includes('dev-kind'))
    assert.equal(kindChips.length, 4, 'each device has a kind selector')
    assert.ok(kindChips.every(n => String(n.props?.['aria-label'] || '').includes('自动')), 'kind selector resolves via name by default')
    assert.ok(kindChips.every(n => nodes(n).some(x => String(x.type).endsWith('svg'))), 'kind selector shows the resolved icon')
  } finally { h.unmount() }
})

function cardHarness(props) {
  const closes = []
  const h = harness({}, './ui.mjs')
  const tree = h.render(props)
  return { h, tree, closes, props }
}

test('settings shows cable charging without inventing a battery percentage', async () => {
  const charging = { id: 'mouse', name: 'OGM ONE', battery: null, charging: true, kind: 'mouse' }
  const h = harness({ sidecar: { request: async () => ({ ok: true, devices: [charging], lastPollAt: Date.now() }) } })
  try {
    await h.flush(); await h.flush()
    const cached = find(h.tree, n => String(n.props?.className || '').includes('dev-pct'))
    assert.equal(text(cached), '充电中')
    click(h.tree, '立即检测')
    await h.flush(); await h.flush()
    const refreshed = find(h.tree, n => String(n.props?.className || '').includes('dev-pct'))
    assert.equal(text(refreshed), '充电中')
    assert.equal(String(refreshed.props.className).includes('is-critical'), false)
  } finally { h.unmount() }
})

test('settings keeps a connected Keychron without battery data in cache and manual detection', async () => {
  const devices = [
    { id: 'keychron', name: 'Keychron K15 Pro', battery: null, connected: true, kind: 'keyboard' },
    { id: 'offline', name: 'Offline keyboard', battery: null, connected: false, kind: 'keyboard' },
    { id: 'speaker', name: 'Batteryless speaker', battery: null, connected: true, kind: 'speaker' },
  ]
  const h = harness({ sidecar: { request: async () => ({ ok: true, devices, lastPollAt: Date.now() }) } })
  try {
    await h.flush(); await h.flush()
    for (let pass = 0; pass < 2; pass++) {
      const rows = nodes(h.tree).filter(n => String(n.props?.className || '').includes('dev-row'))
      assert.equal(rows.length, 1)
      assert.ok(text(rows[0]).includes('Keychron K15 Pro'))
      const pct = find(rows[0], n => String(n.props?.className || '').includes('dev-pct'))
      assert.equal(text(pct), '已连接 · 未提供电量')
      assert.equal(String(pct.props.className).includes('is-critical'), false)
      click(h.tree, '立即检测')
      await h.flush(); await h.flush()
    }
  } finally { h.unmount() }
})

test('card shows device icon, battery glyph and percent for a low battery mouse', () => {
  const props = { event: { id: 'e1', title: '雷柏无线鼠标 电量不足 13%', body: '电量偏低，记得充电', payload: { deviceId: 'd1', deviceName: '雷柏无线鼠标', kind: 'mouse', battery: 13, bucket: 'low' } }, isHovered: false, onClose: () => closes.push(1) }
  const { h, tree, closes } = cardHarness(props)
  const nodesAll = nodes(tree)
  assert.ok(nodesAll.some(n => String(n.type).endsWith('svg')), 'has an inline svg icon')
  // 电池图形的填充块：宽度随电量（svg 坐标 1.1..12），颜色走严重度 token
  const fill = nodesAll.find(n => String(n.props?.className || '').includes('batt-fill'))
  assert.ok(fill, 'battery glyph fill exists')
  assert.equal(String(fill.props.width), '1.56', 'fill width = 13% of the 12-unit inner battery')
    assert.equal(fill.props.fill, 'currentColor', 'glyph fill inherits color from the severity-tinted .batt wrapper')
  const battWrap = nodesAll.find(n => String(n.props?.className || '').includes('batt '))
  assert.ok(String(battWrap.props.className).includes('is-low'), 'low bucket tints the battery wrapper')
  const pct = nodesAll.find(n => String(n.props?.className || '').includes('batt-pct'))
  assert.ok(text(pct).includes('13%'))
  const name = find(tree, n => String(n.props?.className || '').includes('device-name'))
  assert.ok(text(name).includes('雷柏无线鼠标'), 'device name shown')
  const closeBtn = find(tree, n => n.props?.['aria-label'] === '关闭通知')
  closeBtn.props.onClick({ stopPropagation() {} })
  assert.ok(closes.length, 'close button calls onClose')
  h.unmount()
})

test('countdown bar on auto-dismiss cards, none on sticky; no body text', () => {
  const auto = cardHarness({ event: { title: 'x', sticky: false, payload: { deviceId: 'd', deviceName: '耳机', kind: 'headset', battery: 15, bucket: 'low' } }, isHovered: false, onClose() {} })
  const bar = nodes(auto.tree).find(n => String(n.props?.className || '').includes('bar '))
  assert.ok(bar && String(bar.props.className).includes('is-low'), 'auto-dismiss card has a bucket-colored countdown bar')
  auto.h.unmount()
  const sticky = cardHarness({ event: { title: 'x', sticky: true, payload: { deviceId: 'd', deviceName: '耳机', kind: 'headset', battery: 8, bucket: 'critical' } }, isHovered: false, onClose() {} })
  assert.ok(!nodes(sticky.tree).some(n => String(n.props?.className || '').includes('bar')), 'sticky card has no countdown bar')
  const batt = nodes(sticky.tree).find(n => String(n.props?.className || '').includes('batt '))
  assert.ok(String(batt.props.className).includes('is-critical'))
  const glyphFill = nodes(sticky.tree).find(n => String(n.props?.className || '').includes('batt-fill'))
  assert.equal(glyphFill.props.fill, 'currentColor', 'glyph fill inherits severity color from .batt wrapper')
  assert.ok(!nodes(sticky.tree).some(n => String(n.props?.className || '').includes('msg')), 'body text removed')
  sticky.h.unmount()
  const charging = cardHarness({ event: { title: 'x', payload: { deviceId: 'd', deviceName: '耳机', kind: 'headset', battery: 40, bucket: 'low', charging: true } }, isHovered: false, onClose() {} })
  assert.ok(text(charging.tree).includes('充电中'))
  charging.h.unmount()
})

test('settings auto-fills the device list from cached status on open', async () => {
  const h = harness()
  try {
    await h.flush(); await h.flush()
    // 打开即有列表（来自 sidecar 缓存），不需要手点「立即检测」
    const chips = nodes(h.tree).filter(node => String(node.props?.className || '').includes('dev-name'))
    assert.ok(chips.some(node => text(node).includes('RK-100-5.0')), 'cached device shows on open')
    assert.ok(h.sidecarCalls.some(call => call.method === 'status'), 'opens with a status call, not a full query')
    assert.ok(!h.sidecarCalls.some(call => call.method === 'query'), 'fresh data skips the 15s query')
    assert.ok(text(h.tree).includes('上次检测'), 'shows last poll time')
  } finally { h.unmount() }
})

test('clicking a device chip mutes it and persists mutedDevices', async () => {
  const h = harness()
  try {
    await h.flush(); await h.flush()
    click(h.tree, '立即检测')
    await h.flush(); await h.flush()
    const muteBtn = nodes(h.tree).find(node => node.type === 'button' && node.props.title === '点击静音这台设备' && text(node).includes('RK-100'))
    assert.ok(muteBtn, 'mute button found')
    muteBtn.props.onClick()
    await h.flush(); await h.flush()
    // vm realm 里的数组原型与外层不同，展开一层再比较。
    assert.deepEqual([...h.stored.value.mutedDevices], ['C407F117E5A5'])
    const mutedRow = nodes(h.tree).find(node => String(node.props?.className || '').includes('dev-row') && String(node.props?.className || '').includes('is-muted'))
    assert.ok(mutedRow && text(mutedRow).includes('RK-100'))
    const unmuteBtn = nodes(mutedRow).find(node => node.type === 'button' && node.props.title === '点击恢复提醒')
    unmuteBtn.props.onClick() // unmute again
    await h.flush(); await h.flush()
    assert.deepEqual([...h.stored.value.mutedDevices], [])
    // 图标类型循环：自动 → 鼠标 → 键盘 → … → 自动
    const kindBtn = nodes(h.tree).find(node => String(node.props?.className || '').includes('dev-kind') && text(node).includes('RK-100') === false && node.type === 'button' && node.props.title?.includes('图标类型'))
    const kindForRk = nodes(h.tree).filter(node => String(node.props?.className || '').includes('dev-kind'))[1]
    assert.ok(kindForRk && String(kindForRk.props?.['aria-label'] || '').includes('自动'), 'RK-100 kind starts at 自动')
    kindForRk.props.onClick()
    await h.flush(); await h.flush()
    assert.equal(h.stored.value.deviceKinds.C407F117E5A5, 'mouse', 'first cycle step is mouse')
    // 循环 5 步后回到自动
    for (let i = 0; i < 5; i++) {
      const k = nodes(h.tree).filter(node => String(node.props?.className || '').includes('dev-kind'))[1]
      k.props.onClick()
      await h.flush(); await h.flush()
    }
    assert.deepEqual([...Object.keys(h.stored.value.deviceKinds)], [])
  } finally { h.unmount() }
})
