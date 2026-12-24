import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

function component(file, plugin = {}) {
  const values = [], effects = [], timers = new Set()
  let cursor, mounted = false, nodes
  const React = {
    Fragment: 'fragment',
    createElement(type, props, ...children) {
      const node = { type, ...props, children: children.flat() }
      nodes.push(node)
      return node
    },
    useMemo: compute => compute(),
    useState(initial) {
      const index = cursor++
      if (!(index in values)) values[index] = typeof initial === 'function' ? initial() : initial
      return [values[index], next => { values[index] = typeof next === 'function' ? next(values[index]) : next }]
    },
    useRef(initial) { return values[cursor++] ??= { current: initial } },
    useEffect(effect) { if (!mounted) effects.push(effect) },
  }
  const alerts = []
  const hero = new Proxy({ Toast: { Provider: 'ToastProvider' }, ToastQueue: class { add(item) { alerts.push(item.title) } } },
    { get: (target, key) => target[key] ?? key })
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
  const render = runInNewContext(source.replace('export default function ', 'function ') + (file === 'ui.mjs' ? '\nTimerCard' : '\nTimerSettings'), {
    plugin, __CATRACE_REACT__: React, __CATRACE_HEROUI__: hero,
    __CATRACE_SETTINGS_UI__: { SettingsCard: 'SettingsCard', SettingsCardRow: 'SettingsCardRow' },
    setTimeout(callback) { timers.add(callback); return callback }, clearTimeout(callback) { timers.delete(callback) },
  })
  const cleanups = []
  return {
    alerts,
    draw(props) {
      nodes = []
      cursor = 0
      render(props)
      if (!mounted) cleanups.push(...effects.map(effect => effect()))
      mounted = true
    },
    field: label => nodes.find(node => node['aria-label'] === label),
    button: label => nodes.find(node => node.type === 'Button' && node.children[0] === label),
    unmount() {
      for (const cleanup of cleanups) cleanup?.()
      assert.equal(timers.size, 0)
    },
  }
}

const flush = () => new Promise(resolve => setImmediate(resolve))

test('editing an existing daily rule preserves its fields and flushes the new schedule without plugin enabled', async () => {
  const saves = []
  const rule = { id: 'daily', mode: 'daily', title: '喝水 O0-I1l', body: '补水。', daily_times: ['10:00'],
    sound_volume: 0, sound_enabled: true, sound_path: 'tone.wav', accent_color: '#abc', sticky: true, card_duration_sec: 12 }
  const ui = component('settings.mjs', {
    config: { get: async () => ({ rules: [{ id: '__builtin_eye__', enabled: false }, rule] }), set: async value => saves.push(value) },
    storage: { get: async () => ({}) },
  })
  ui.draw()
  await flush()
  ui.draw()
  ui.button('编辑').onClick()
  ui.draw()
  ui.field('回来后提醒').onChange(true)
  ui.field('仅工作日').onChange(true)
  ui.field('限定时段').onChange(true)
  ui.draw()
  ui.field('开始时间').onChange({ target: { value: '11:00' } })
  ui.draw()
  ui.button('保存').onClick()
  assert.equal(ui.alerts.length, 1)
  ui.field('开始时间').onChange({ target: { value: '08:00' } })
  ui.draw()
  ui.button('保存').onClick()
  ui.unmount()
  await flush()
  assert.equal(saves.length, 1)
  assert.ok(!('enabled' in saves[0]))
  const saved = saves[0].rules.find(item => item.id === 'daily')
  for (const [key, value] of Object.entries(rule)) assert.deepEqual(structuredClone(saved[key]), value, key)
  assert.ok(saved.started_at && saved.wait_active && saved.weekdays_only)
  assert.equal(saved.start_time, '08:00')
  assert.equal(saved.end_time, '18:00')
})

test('preview has a separate key; card buttons forward the declared localized actions', async () => {
  const published = []
  const ui = component('settings.mjs', {
    config: { get: async () => ({}) }, storage: { get: async () => ({}) },
    events: { publish: async event => published.push(event) }, i18n: { getLocale: async () => 'zh-CN' },
  })
  ui.draw()
  await flush()
  ui.draw()
  ui.button('测试').onClick()
  await flush()
  ui.unmount()
  const event = { ...published[0], id: 'test' }
  assert.equal(event.payload.preview, true)
  assert.equal(event.dedupeKey, 'reminder.timer.preview:__builtin_eye__')
  const card = component('ui.mjs')
  const actions = []
  const props = { event, onAction: action => actions.push(action) }
  card.draw(props)
  assert.equal(card.button('跳过'), undefined)
  card.button('稍后提醒').onClick()
  card.draw(props)
  for (const minutes of [1, 5, 10, 15, 30]) card.field(`${minutes} 分钟后`).onClick()
  card.button('知道了').onClick()
  card.field('关闭并忽略').onClick()
  assert.deepEqual(actions, Array.from(event.actions, action => action.id))
  card.draw({ ...props, event: { ...event, id: 'other' } })
  assert.equal(card.field('5 分钟后'), undefined)
  card.unmount()
})
