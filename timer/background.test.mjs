import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('background.mjs', import.meta.url), 'utf8')
const at = (time, day = 21) => new Date(`2026-12-${day}T${time}:00`).getTime() / 1000

async function harness(options, start = at('09:00')) {
  const rule = { enabled: true, id: 'water', mode: 'interval', interval_minutes: 2, ...options }
  const env = { rule, now: start, events: [], rows: [], active: false, minuteActive: null, nowActive: null, rest: null, closed: [], data: {} }
  const plugin = {
    config: { get: async () => ({ enabled: true, rules: [{ id: '__builtin_eye__', enabled: false }, rule] }) },
    storage: {
      get: async key => structuredClone(env.data[key]),
      set: async (key, value) => { env.data[key] = structuredClone(value) },
    },
    activity: {
      get: async () => ({ active: env.active }),
      getMinute: async () => ({ active: env.minuteActive ?? env.active }),
      getNow: async () => ({ active: env.nowActive ?? env.active }),
      getLastRealRest: async () => env.rest,
      getRecords: async ({ from, to }) => env.rows.filter(row => row.timestamp >= from && row.timestamp < to),
    },
    events: {
      publish: async event => {
        if (env.fail) throw new Error('offline')
        const id = `event-${env.events.length}`
        env.events.push({ ...event, id })
        return { id }
      },
      close: async id => env.closed.push(id),
    },
    log: { info() {}, warn() {}, error() {} },
    i18n: { getLocale: async () => 'zh-CN' },
  }
  class Clock extends Date {
    static now() { return env.now * 1000 }
    constructor(...args) { super(...(args.length ? args : [Clock.now()])) }
  }
  env.restart = async () => {
    const context = { plugin, Date: Clock, window: { addEventListener() {} }, console, setTimeout() {}, clearTimeout() {}, setInterval() {} }
    const api = await runInNewContext(`(async () => {${source}\nreturn {onMinuteTick, handleResolved} })()`, context)
    env.tick = async now => { env.now = now; await api.onMinuteTick() }
    env.resolve = (event, actionId) => api.handleResolved({ kind: 'timer', eventId: event.id, payload: event.payload, actionId, resolutionKind: actionId ? 'action' : 'dismissed' })
  }
  env.sent = () => env.events.filter(event => !event.payload.dismiss)
  env.record = (time, active) => env.rows.push({ timestamp: at(time), active })
  await env.restart()
  await env.tick(start)
  return env
}

test('settled active minutes count once, not idle or missing time; rest resets progress', async () => {
  const env = await harness({ reset_on_rest: true })
  env.record('09:01', true)
  env.record('09:02', false)
  await env.tick(at('09:02'))
  await env.tick(at('09:02'))
  assert.equal(env.data.runtime.water.active_minutes, 1)
  env.rest = at('09:05')
  env.record('09:06', true)
  await env.tick(at('09:06'))
  assert.equal(env.sent().length, 0)
  await env.restart()
  env.record('09:07', true)
  await env.tick(at('09:07'))
  assert.equal(env.sent().length, 1)
  assert.equal(env.data.runtime.water.active_minutes, 0)
})

test('short breaks pause accumulation and a late minute settlement is counted only once', async () => {
  const env = await harness({})
  env.record('09:01', true)
  await env.tick(at('09:01'))
  env.record('09:02', false)
  await env.tick(at('09:03'))
  assert.equal(env.data.runtime.water.active_minutes, 1)
  env.record('09:03', true)
  await env.tick(at('09:03') + 2)
  await env.tick(at('09:03') + 3)
  assert.equal(env.sent().length, 1)
  assert.equal(env.data.runtime.water.active_minutes, 0)
})

test('daily snooze colliding with another slot fires only once and respects a schedule edit', async () => {
  const env = await harness({ mode: 'daily', daily_times: ['09:00', '09:05'] })
  await env.resolve(env.sent()[0], 'snooze_5')
  await env.tick(at('09:05'))
  await env.tick(at('09:05') + 2)
  assert.equal(env.sent().length, 2)
  await env.resolve(env.sent()[1], 'snooze_30')
  env.rule.started_at = at('09:06')
  env.rule.daily_times = ['10:00']
  await env.tick(at('09:35'))
  assert.equal(env.sent().length, 2)
  assert.equal(env.data.runtime.water.next_at, at('10:00'))
})

test('fixed intervals run while idle and only confirmation moves the anchor', async () => {
  const env = await harness({ mode: 'fixed' })
  await env.tick(at('09:02'))
  env.now += 30
  await env.resolve(env.sent()[0], 'dismiss')
  await env.tick(at('09:04'))
  assert.equal(env.sent().length, 2)
  env.now += 30
  await env.resolve(env.sent()[1], 'ack')
  await env.tick(at('09:06'))
  assert.equal(env.sent().length, 2)
  await env.tick(at('09:06') + 30)
  await env.resolve(env.sent()[2])
  assert.deepEqual(env.data.runtime.__history.map(entry => entry.result), ['unconfirmed', 'ack', 'dismiss'])
})

test('daily return reminders coalesce missed times and do not repeat on restart', async () => {
  const env = await harness({ mode: 'daily', daily_times: ['09:10', '09:20'], wait_active: true })
  await env.tick(at('09:25'))
  assert.equal(env.sent().length, 0)
  assert.equal(env.data.runtime.water.status, 'waiting')
  env.active = true
  await env.tick(at('09:26'))
  await env.restart()
  await env.tick(at('09:27'))
  assert.equal(env.sent().length, 1)
  assert.equal(env.data.runtime.water.next_at, at('09:10', 22))
})

test('return reminders wait for current activity, not a minute that had active seconds earlier', async () => {
  const env = await harness({ mode: 'daily', daily_times: ['09:10'], wait_active: true })
  env.minuteActive = true
  env.nowActive = false
  await env.tick(at('09:10'))
  assert.equal(env.sent().length, 0)
  assert.equal(env.data.runtime.water.status, 'waiting')
  env.nowActive = true
  await env.tick(at('09:11'))
  assert.equal(env.sent().length, 1)
})

test('return reminders recover today after sleep, never carry yesterday into the morning', async () => {
  const env = await harness({ mode: 'daily', daily_times: ['10:00'], wait_active: true })
  env.active = true
  await env.tick(at('11:00', 22))
  assert.equal(env.sent().length, 1)
  await env.tick(at('08:00', 24))
  assert.equal(env.sent().length, 1)
  assert.equal(env.data.runtime.water.next_at, at('10:00', 24))
})

test('a sticky dismissal after several cycles keeps the next fixed slot, not an immediate repeat', async () => {
  const env = await harness({ mode: 'fixed', sticky: true })
  await env.tick(at('09:02'))
  env.now = at('09:09')
  await env.resolve(env.sent()[0], 'dismiss')
  await env.tick(at('09:09'))
  assert.equal(env.sent().length, 1)
  assert.equal(env.data.runtime.water.next_at, at('09:10'))
})

test('a Friday night window includes early Saturday, but not Saturday night', async () => {
  const env = await harness({ mode: 'daily', daily_times: ['01:00', '22:00'], weekdays_only: true, start_time: '22:00', end_time: '02:00' }, at('22:00', 18))
  await env.tick(at('01:00', 19))
  await env.tick(at('22:00', 19))
  assert.equal(env.sent().length, 2)
  assert.equal(env.data.runtime.water.next_at, at('22:00'))
})

test('working days and time windows constrain daily and active rules', async () => {
  const env = await harness({ mode: 'daily', daily_times: ['08:00', '09:00', '18:00'], weekdays_only: true, start_time: '09:00', end_time: '18:00' }, at('08:00', 19))
  assert.equal(env.data.runtime.water.next_at, at('09:00'))
  await env.tick(at('09:00'))
  await env.tick(at('18:00'))
  assert.equal(env.sent().length, 1)
  const active = await harness({ start_time: '09:02', end_time: '10:00' })
  for (const time of ['09:01', '09:02', '09:03']) active.record(time, true)
  await active.tick(at('09:03'))
  assert.equal(active.data.runtime.water.active_minutes, 1)
})

test('one-off snooze survives restart, never repeats and previews never change state', async () => {
  const env = await harness({ mode: 'once', once_at: at('09:01') })
  await env.tick(at('09:02'))
  const first = env.sent()[0]
  assert.deepEqual(Array.from(first.actions, action => action.id), ['snooze_1', 'snooze_5', 'snooze_10', 'snooze_15', 'snooze_30', 'ack', 'dismiss'])
  await env.resolve(first, 'snooze_15')
  const snapshot = structuredClone(env.data)
  for (const action of [undefined, 'ack', 'snooze_1', 'dismiss']) await env.resolve({ ...first, payload: { ...first.payload, preview: true } }, action)
  assert.deepEqual(env.data, snapshot)
  await env.restart()
  await env.tick(at('09:16'))
  assert.equal(env.sent().length, 1)
  await env.tick(at('09:17'))
  await env.resolve(env.sent()[1], 'ack')
  await env.tick(at('09:17', 22))
  assert.equal(env.sent().length, 2)
  assert.equal(env.data.runtime.water.status, 'done')
})

test('sticky holds until handled; failed snooze delivery retries, disable cancels it', async () => {
  const env = await harness({ mode: 'fixed', sticky: true })
  await env.tick(at('09:02'))
  await env.tick(at('09:08'))
  assert.equal(env.sent().length, 1)
  await env.resolve(env.sent()[0], 'snooze_5')
  assert.equal(env.events.at(-1).payload.dismiss, true)
  assert.ok(env.closed.includes(env.events.at(-1).id))
  env.fail = true
  await env.tick(at('09:13'))
  env.fail = false
  await env.tick(at('09:14'))
  assert.equal(env.sent().length, 2)
  await env.resolve(env.sent()[1], 'snooze_30')
  env.rule.enabled = false
  await env.tick(at('09:15'))
  env.rule.enabled = true
  await env.tick(at('09:45'))
  assert.equal(env.sent().length, 2)
})
