import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { pathToFileURL } from 'node:url'
import {
  buildOpenCodePluginSource,
  installOpenCode,
  uninstallOpenCode,
  opencodeStatus,
  opencodePluginPath,
  OPENCODE_MARKER,
} from './opencode-config.mjs'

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
