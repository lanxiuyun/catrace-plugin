import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { pathToFileURL } from 'node:url'
import {
  buildOpenCodePluginSource,
  buildOpencodeForegroundScript,
  installOpenCode,
  uninstallOpenCode,
  opencodeStatus,
  opencodePluginPath,
  OPENCODE_MARKER,
} from './opencode-config.mjs'

const FOREGROUND_OVERRIDE = '__catraceOpencodeForegroundOverride'
function stubForeground(t, value) {
  globalThis[FOREGROUND_OVERRIDE] = typeof value === 'function' ? value : async () => value
  t.after(() => { delete globalThis[FOREGROUND_OVERRIDE] })
}

function withTempConfig(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catrace-opencode-config-'))
  const previous = process.env.OPENCODE_CONFIG_DIR
  process.env.OPENCODE_CONFIG_DIR = dir
  t.after(() => {
    if (previous === undefined) delete process.env.OPENCODE_CONFIG_DIR
    else process.env.OPENCODE_CONFIG_DIR = previous
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('generated plugin source is self-contained and exposes V1 + V2 entrypoints', () => {
  const source = buildOpenCodePluginSource({ port: 24567 })
  assert.ok(source.includes(OPENCODE_MARKER))
  assert.ok(source.includes('const CATRACE_PORT = 24567'))
  assert.ok(source.includes("id: 'catrace-agent-notify'"))
  assert.ok(source.includes('setup(ctx) {'))
  assert.ok(source.includes('async server(ctx) {'))
  assert.ok(source.includes('export default catraceDefinition'))
  assert.ok(source.includes('export const CatraceNotifyHook'))
  assert.ok(!/^\s*import\s/m.test(source), '插件文件不应有 bare import')
  assert.ok(!source.includes('__dirname'))
  assert.ok(source.includes('GetForegroundWindow'))
  assert.ok(source.includes('runningChildren'))
  assert.ok(source.includes('catraceSessions'))
  assert.ok(source.includes('catraceDarwinForeground'))
  assert.ok(source.includes('catraceLinuxForeground'))
  assert.ok(source.includes('xdotool'))
  assert.ok(source.includes('osascript'))
  const foregroundScript = buildOpencodeForegroundScript()
  assert.match(foregroundScript, /GetForegroundWindow/)
  assert.match(foregroundScript, /AttachConsole/)
  assert.match(foregroundScript, /opencode\\\.exe/)
  assert.match(foregroundScript, /serve/)
  assert.match(foregroundScript, /SelectionItemPattern/)
  assert.match(foregroundScript, /CATRACE_FOREGROUND_TITLE/)
})

test('install/uninstall are idempotent and never overwrite a foreign file', (t) => {
  withTempConfig(t)
  const pluginPath = opencodePluginPath()
  assert.equal(opencodeStatus().detected, true)
  assert.equal(opencodeStatus().installed, false)

  assert.equal(installOpenCode().ok, true)
  assert.equal(opencodeStatus().installed, true)
  installOpenCode()
  assert.ok(fs.readFileSync(pluginPath, 'utf8').includes(OPENCODE_MARKER))

  assert.equal(uninstallOpenCode().removed, 1)
  assert.equal(uninstallOpenCode().removed, 0)
  assert.equal(opencodeStatus().installed, false)

  fs.mkdirSync(path.dirname(pluginPath), { recursive: true })
  const foreign = 'export default {} // 用户自己的文件'
  fs.writeFileSync(pluginPath, foreign)
  assert.throws(() => installOpenCode(), /不是 Catrace 管理的文件/)
  assert.equal(fs.readFileSync(pluginPath, 'utf8'), foreign)
  assert.equal(uninstallOpenCode().removed, 0)
  assert.equal(opencodeStatus().installed, false)
})

test('generated plugin maps OpenCode events to Catrace /state payloads', async (t) => {
  stubForeground(t, false)
  const received = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      received.push({
        url: req.url,
        method: req.method,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{}')
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catrace-opencode-plugin-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, `plugin-${Date.now()}.mjs`)
  fs.writeFileSync(file, buildOpenCodePluginSource({ port: server.address().port }))
  const plugin = await import(pathToFileURL(file).href)
  assert.equal(typeof plugin.default, 'object')
  assert.equal(plugin.default.id, 'catrace-agent-notify')
  assert.equal(typeof plugin.default.setup, 'function')
  assert.equal(typeof plugin.default.server, 'function')

  const cases = [
    [{ type: 'session.created', properties: { sessionID: 's1' } }, 'SessionStart', 's1'],
    [{ type: 'message.updated', properties: { sessionID: 's1', info: { role: 'user' } } }, 'UserPromptSubmit', 's1'],
    [{ type: 'session.idle', properties: { sessionID: 's1' } }, 'Stop', 's1'],
    [{ type: 'session.error', properties: { sessionID: 's1', error: 'boom' } }, 'StopFailure', 's1'],
    [{ type: 'permission.asked', properties: { sessionID: 's1', permission: { name: 'bash' } } }, 'PermissionRequest', 's1'],
    // V2 事件：字段在 data，额度耗尽/API 失败走 execution.failed
    [{ type: 'session.execution.started', data: { sessionID: 'v2-s1' } }, 'UserPromptSubmit', 'v2-s1'],
    [{ type: 'session.execution.failed', data: { sessionID: 'v2-s1', error: { type: 'APIError', status: 429, message: 'insufficient quota' } } }, 'StopFailure', 'v2-s1'],
    [{ type: 'session.execution.succeeded', data: { sessionID: 'v2-s1' }, location: { directory: '/tmp/demo-project' } }, 'Stop', 'v2-s1'],
    [{ type: 'permission.asked', data: { sessionID: 'v2-s1', action: 'bash', message: '允许写入文件？' } }, 'PermissionRequest', 'v2-s1'],
    [{ type: 'form.created', data: { form: { id: 'form-1', sessionID: 'v2-s1', title: '选择题', fields: [] } } }, 'Notification', 'v2-s1'],
  ]
  for (const [event] of cases) {
    const hooks = await plugin.CatraceNotifyHook()
    await hooks.event({ event })
  }
  // 未映射事件与 assistant 消息都不应产生通知
  const hooks = await plugin.CatraceNotifyHook()
  await hooks.event({ event: { type: 'file.edited', properties: { sessionID: 's1' } } })
  await hooks.event({ event: { type: 'message.updated', properties: { sessionID: 's1', info: { role: 'assistant' } } } })

  assert.equal(received.length, cases.length)
  received.forEach((entry, index) => {
    assert.equal(entry.url, '/state')
    assert.equal(entry.method, 'POST')
    assert.equal(entry.body.agentId, 'opencode')
    assert.equal(entry.body.event, cases[index][1])
    assert.equal(entry.body.sessionId, cases[index][2])
  })
  assert.equal(received.find((entry) => entry.body.event === 'StopFailure' && entry.body.sessionId === 's1').body.prompt, 'boom')
  assert.equal(received.find((entry) => entry.body.event === 'StopFailure' && entry.body.sessionId === 'v2-s1').body.prompt, 'insufficient quota')
  assert.match(received.find((entry) => entry.body.sessionId === 's1' && entry.body.event === 'PermissionRequest').body.prompt, /需要你批准/)
  assert.equal(received.find((entry) => entry.body.sessionId === 's1' && entry.body.event === 'PermissionRequest').body.tool_name, 'bash')
  assert.equal(received.find((entry) => entry.body.sessionId === 'v2-s1' && entry.body.event === 'PermissionRequest').body.tool_name, 'bash')
  assert.equal(received.find((entry) => entry.body.sessionId === 'v2-s1' && entry.body.event === 'PermissionRequest').body.prompt, '允许写入文件？')
  assert.equal(received.find((entry) => entry.body.sessionId === 'v2-s1' && entry.body.event === 'Stop').body.cwd, '/tmp/demo-project')
  assert.match(received.find((entry) => entry.body.sessionId === 'v2-s1' && entry.body.event === 'Notification').body.prompt, /回答问题/)

  // 重复投递（多个插件实例/热重载残留）只上报一次
  const before = received.length
  const duplicateHooks = await plugin.CatraceNotifyHook()
  for (let i = 0; i < 3; i++) {
    await duplicateHooks.event({ event: { type: 'session.idle', data: { sessionID: 'dup-session' } } })
  }
  assert.equal(received.length, before + 1)
})

test('V2 setup subscribes to the event stream and cleans up', async (t) => {
  stubForeground(t, false)
  const received = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      received.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{}')
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catrace-opencode-v2-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, `plugin-v2-${Date.now()}.mjs`)
  fs.writeFileSync(file, buildOpenCodePluginSource({ port: server.address().port }))
  const plugin = await import(pathToFileURL(file).href)

  const cleanup = plugin.default.setup({
    event: {
      subscribe: () => (async function* () {
        yield { type: 'session.idle', data: { sessionID: 'v2-session' } }
      })(),
    },
  })
  const deadline = Date.now() + 2000
  while (!received.length && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  cleanup()

  assert.equal(received.length, 1)
  assert.equal(received[0].agentId, 'opencode')
  assert.equal(received[0].event, 'Stop')
  assert.equal(received[0].sessionId, 'v2-session')
})

async function withOpenCodePlugin(t, fn, ctx = {}) {
  const received = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      received.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{}')
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catrace-opencode-bg-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, `plugin-bg-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`)
  fs.writeFileSync(file, buildOpenCodePluginSource({ port: server.address().port }))
  const plugin = await import(pathToFileURL(file).href)
  const hooks = await plugin.CatraceNotifyHook(ctx)
  await fn({ received, emit: (event) => hooks.event({ event }) })
}

test('generated plugin silences child sessions and defers parent Stop while background children run', async (t) => {
  stubForeground(t, false)
  await withOpenCodePlugin(t, async ({ received, emit }) => {
    const tag = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const root = `bg-root-${tag}`
    const child = `bg-child-${tag}`

    await emit({ type: 'session.created', data: { sessionID: root, title: 'Root' } })
    await emit({ type: 'session.created', data: { sessionID: child, parentID: root, title: 'Child' } })
    await emit({ type: 'session.execution.started', data: { sessionID: child } })
    await emit({ type: 'session.execution.started', data: { sessionID: root } })
    // 父会话先结束本轮去等待后台子任务：不能提示“任务已完成”。
    await emit({ type: 'session.execution.succeeded', data: { sessionID: root } })
    assert.equal(received.filter((row) => row.sessionId === child).length, 0)
    assert.equal(received.filter((row) => row.sessionId === root && row.event === 'Stop').length, 0)

    // 子任务完成本身不通知；它唤醒父会话，父会话最终完成只提示一次。
    await emit({ type: 'session.execution.succeeded', data: { sessionID: child } })
    await emit({ type: 'session.execution.started', data: { sessionID: root } })
    await emit({ type: 'session.execution.succeeded', data: { sessionID: root } })
    const stops = received.filter((row) => row.sessionId === root && row.event === 'Stop')
    assert.equal(stops.length, 1)
    assert.equal(received.filter((row) => row.sessionId === child).length, 0)

    // 子会话的权限请求仍需通知，避免后台任务卡在审批。
    await emit({ type: 'permission.asked', data: { sessionID: child, permission: { name: 'bash' } } })
    const permissions = received.filter((row) => row.sessionId === child)
    assert.equal(permissions.length, 1)
    assert.equal(permissions[0].event, 'PermissionRequest')

    // 子会话删除后不再阻塞父会话完成。
    const root2 = `bg-root2-${tag}`
    const child2 = `bg-child2-${tag}`
    await emit({ type: 'session.created', data: { sessionID: root2 } })
    await emit({ type: 'session.created', data: { sessionID: child2, parentID: root2 } })
    await emit({ type: 'session.execution.started', data: { sessionID: child2 } })
    await emit({ type: 'session.execution.started', data: { sessionID: root2 } })
    await emit({ type: 'session.deleted', data: { sessionID: child2 } })
    await emit({ type: 'session.execution.succeeded', data: { sessionID: root2 } })
    assert.equal(received.filter((row) => row.sessionId === root2 && row.event === 'Stop').length, 1)
  })
})

test('generated plugin tracks session titles and passes the session title to the foreground probe', async (t) => {
  const probes = []
  stubForeground(t, async (input) => { probes.push(input); return false })
  await withOpenCodePlugin(t, async ({ received, emit }) => {
    const tag = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const sessionID = `title-root-${tag}`
    await emit({ type: 'session.created', data: { sessionID, title: '旧标题' } })
    await emit({ type: 'session.renamed', data: { sessionID, title: '新会话标题' }, location: { directory: 'D:/demo' } })
    await emit({ type: 'session.execution.succeeded', data: { sessionID } })
    const stop = received.find((row) => row.sessionId === sessionID && row.event === 'Stop')
    assert.equal(stop.sessionTitle, '新会话标题')
    assert.equal(stop.cwd, 'D:/demo')
    assert.equal(probes.at(-1).title, '新会话标题')
  })
})

test('resolves missing session title and directory through OpenCode client for parallel sessions', async (t) => {
  stubForeground(t, false)
  const tag = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  const sessionA = `parallel-a-${tag}`
  const sessionB = `parallel-b-${tag}`
  const infos = {
    [sessionA]: { title: '并行任务 A', location: { directory: 'D:/project-a' } },
    [sessionB]: { title: '并行任务 B', location: { directory: 'D:/project-b' } },
  }
  const ctx = {
    directory: 'D:/plugin-instance-wrong',
    client: {
      session: {
        get: async ({ path }) => ({ data: infos[path.id] }),
      },
    },
  }
  await withOpenCodePlugin(t, async ({ received, emit }) => {
    await emit({ type: 'session.execution.started', data: { sessionID: sessionA } })
    await emit({ type: 'session.execution.started', data: { sessionID: sessionB } })
    await new Promise((resolve) => setTimeout(resolve, 20))
    await emit({ type: 'session.execution.succeeded', data: { sessionID: sessionA } })
    await emit({ type: 'session.execution.succeeded', data: { sessionID: sessionB } })
    const stopA = received.find((row) => row.sessionId === sessionA && row.event === 'Stop')
    const stopB = received.find((row) => row.sessionId === sessionB && row.event === 'Stop')
    assert.equal(stopA.cwd, 'D:/project-a')
    assert.equal(stopA.sessionTitle, '并行任务 A')
    assert.equal(stopB.cwd, 'D:/project-b')
    assert.equal(stopB.sessionTitle, '并行任务 B')
  }, ctx)
})

test('does not block event notifications on a slow OpenCode session lookup', async (t) => {
  stubForeground(t, false)
  const tag = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  const sessionID = `slow-lookup-${tag}`
  const ctx = {
    directory: 'D:/plugin-instance-dir',
    client: {
      session: {
        get: () => new Promise(() => {}),
      },
    },
  }
  await withOpenCodePlugin(t, async ({ received, emit }) => {
    await emit({ type: 'session.execution.succeeded', data: { sessionID } })
    assert.equal(received.filter((row) => row.sessionId === sessionID && row.event === 'Stop').length, 1)
  }, ctx)
})

test('keeps the session directory on locationless background-wake completion events', async (t) => {
  stubForeground(t, false)
  await withOpenCodePlugin(t, async ({ received, emit }) => {
    const tag = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const sessionID = `dir-root-${tag}`
    // 已有会话在插件启动后不一定再收到 session.created：先从普通事件补录会话目录。
    await emit({ type: 'session.execution.started', data: { sessionID }, location: { directory: 'D:/project-a' } })
    await emit({ type: 'session.created', data: { sessionID: `dir-child-${tag}`, parentID: sessionID }, location: { directory: 'D:/project-a' } })
    await emit({ type: 'session.execution.succeeded', data: { sessionID: `dir-child-${tag}` } })
    // 后台任务全部结束后，父会话唤醒完成事件可能不带 location；不能退回插件实例的 ctx.location。
    await emit({ type: 'session.execution.succeeded', data: { sessionID } })
    const stop = received.find((row) => row.sessionId === sessionID && row.event === 'Stop')
    assert.equal(stop.cwd, 'D:/project-a')
  }, { directory: 'D:/plugin-location-wrong' })
})

test('posts the deferred Stop after all child sessions end even if the parent emits no new completion', async (t) => {
  stubForeground(t, false)
  await withOpenCodePlugin(t, async ({ received, emit }) => {
    const tag = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const root = `defer-root-${tag}`
    const child = `defer-child-${tag}`
    await emit({ type: 'session.created', data: { sessionID: root, title: '延迟完成任务' }, location: { directory: 'D:/defer-project' } })
    await emit({ type: 'session.created', data: { sessionID: child, parentID: root, title: '子任务' } })
    await emit({ type: 'session.execution.started', data: { sessionID: child } })
    await emit({ type: 'session.execution.succeeded', data: { sessionID: root } })
    assert.equal(received.filter((row) => row.sessionId === root && row.event === 'Stop').length, 0)
    await emit({ type: 'session.execution.succeeded', data: { sessionID: child } })
    await new Promise((resolve) => setTimeout(resolve, 5200))
    const stops = received.filter((row) => row.sessionId === root && row.event === 'Stop')
    assert.equal(stops.length, 1)
    assert.equal(stops[0].cwd, 'D:/defer-project')
    assert.equal(stops[0].sessionTitle, '延迟完成任务')
  })
})

test('generated plugin skips POST while OpenCode is foreground and resumes after focus leaves', async (t) => {
  stubForeground(t, true)
  await withOpenCodePlugin(t, async ({ received, emit }) => {
    const tag = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const sessionID = `fg-root-${tag}`
    await emit({ type: 'session.created', data: { sessionID } })
    await emit({ type: 'session.execution.started', data: { sessionID } })
    await emit({ type: 'session.execution.succeeded', data: { sessionID } })
    assert.equal(received.length, 0)

    globalThis[FOREGROUND_OVERRIDE] = async () => false
    await emit({ type: 'session.execution.succeeded', data: { sessionID } })
    assert.equal(received.length, 1)
    assert.equal(received[0].sessionId, sessionID)
    assert.equal(received[0].event, 'Stop')
  })
})
