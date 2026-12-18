import fs from 'node:fs'
import path from 'node:path'
import { HTTP_PORT } from './constants.mjs'
import { home } from './hooks/shared.mjs'

// 生成文件里的标记：只覆盖/删除由本插件写入的文件，绝不碰用户自己的同名文件。
export const OPENCODE_MARKER = 'catrace-agent-notify:managed'
const PLUGIN_FILE = 'catrace-agent-notify.js'

export function opencodeConfigDir() {
  if (process.env.OPENCODE_CONFIG_DIR) return path.resolve(process.env.OPENCODE_CONFIG_DIR)
  return path.join(home(), '.config', 'opencode')
}

export function opencodePluginPath() {
  return path.join(opencodeConfigDir(), 'plugins', PLUGIN_FILE)
}

/**
 * 生成自包含的 OpenCode 插件源码。
 * - 无 bare import / 相对 import：直接放进 OpenCode 插件目录即可加载。
 * - 同时暴露 V1 命名导出、default.server()（新版 V1）与 V2 的 id/setup。
 *   两个版本互不兼容，但读取的是同一个事件归一化/上报函数。
 */
export function buildOpenCodePluginSource({ port = HTTP_PORT } = {}) {
  const safePort = Number(port) || HTTP_PORT
  return `// ${OPENCODE_MARKER}
// 由 Catrace agent-notify 插件生成；重启 OpenCode 后生效，请勿手工编辑。
const CATRACE_PORT = ${safePort}

function catraceFirst(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function catraceHash(value) {
  let hash = 0
  for (let i = 0; i < value.length; i++) hash = (hash * 31 + value.charCodeAt(i)) | 0
  return (hash >>> 0).toString(36)
}

function catraceSessionId(sessionID, cwd) {
  return catraceFirst(sessionID) || ('opencode:' + catraceHash(cwd || 'default'))
}

// OpenCode 可能把同一个插件加载成多个实例（含热重载残留），事件会重复到达。
// 同一会话同一事件在短时间内只上报一次，避免重复卡片/重复提示音。
const catraceSeen = globalThis.__catraceOpencodeSeen || (globalThis.__catraceOpencodeSeen = new Map())
function catraceDuplicate(key) {
  const now = Date.now()
  const previous = catraceSeen.get(key)
  if (previous && now - previous < 3000) return true
  catraceSeen.set(key, now)
  if (catraceSeen.size > 512) catraceSeen.clear()
  return false
}

// OpenCode 原生事件 -> Catrace 共享事件；返回 null 表示不通知。
function catraceMap(type, rawProps) {
  const props = rawProps && typeof rawProps === 'object' ? rawProps : {}
  const info = props.info && typeof props.info === 'object' ? props.info : {}
  const session = props.session && typeof props.session === 'object' ? props.session : {}
  const permission = props.permission && typeof props.permission === 'object' ? props.permission : {}
  const error = props.error && typeof props.error === 'object' ? props.error : {}
  const form = props.form && typeof props.form === 'object' ? props.form : {}
  const sessionID = catraceFirst(props.sessionID, session.id, info.sessionID, session.sessionID, form.sessionID, props.id)
  const cwd = catraceFirst(props.cwd, props.directory, props.worktree)
  const title = catraceFirst(props.title, session.title, info.title, form.title, props.sessionTitle)
  const errorMessage = catraceFirst(error.message, props.error, props.message, info.error)

  switch (type) {
    case 'session.created':
      return { event: 'SessionStart', sessionID, cwd, title }
    // V1 用 message.updated(role=user)，V2 用 execution.started 表示开始本轮任务。
    case 'message.updated':
      if (info.role !== 'user' && props.role !== 'user' && info.author?.role !== 'user') return null
      return { event: 'UserPromptSubmit', sessionID, cwd, title }
    case 'session.execution.started':
      return { event: 'UserPromptSubmit', sessionID, cwd, title }
    // V2 的 session.idle 只在 schema 中声明、运行时并不发送；完成走 execution.succeeded。
    case 'session.idle':
    case 'session.execution.succeeded':
      return { event: 'Stop', sessionID, cwd, title }
    // V1 叫 session.error；V2 额度耗尽 / API 失败走 execution.failed。
    case 'session.error':
    case 'session.execution.failed':
      return {
        event: 'StopFailure', sessionID, cwd, title,
        message: errorMessage || '执行中断，请查看 OpenCode 终端',
      }
    case 'permission.asked':
      return {
        event: 'PermissionRequest', sessionID, cwd, title,
        message: catraceFirst(props.message, 'OpenCode 需要你批准，请回到终端确认'),
        toolName: catraceFirst(permission.name, permission.tool, props.tool, props.toolName, props.action, info.name),
      }
    case 'form.created':
      return {
        event: 'Notification', sessionID, cwd, title,
        message: 'OpenCode 需要你回答问题，请回到终端确认',
      }
    default:
      return null
  }
}

async function catraceEmit(rawEvent, ctxCwd) {
  try {
    const type = rawEvent && (rawEvent.type || (rawEvent.event && rawEvent.event.type))
    // V2 事件把字段放在 data；V1 事件/事件 hook 放在 properties。
    const props = rawEvent && (
      rawEvent.data || rawEvent.properties ||
      (rawEvent.event && (rawEvent.event.data || rawEvent.event.properties)) ||
      rawEvent
    )
    const mapped = catraceMap(type, props)
    if (!mapped) return

    const eventCwd = catraceFirst(
      rawEvent && rawEvent.location && rawEvent.location.directory,
      rawEvent && rawEvent.event && rawEvent.event.location && rawEvent.event.location.directory,
    )
    const cwd = catraceFirst(mapped.cwd, eventCwd, ctxCwd)
    const sessionId = catraceSessionId(mapped.sessionID, cwd)
    if (catraceDuplicate(sessionId + ':' + mapped.event)) return

    const body = {
      agentId: 'opencode',
      event: mapped.event,
      sessionId,
      cwd,
      sessionTitle: mapped.title,
      // sidecar 的 normalizeHookData 从 prompt 取正文（message 字段不被识别）。
      prompt: mapped.message || '',
      timestamp: new Date().toISOString(),
      raw: rawEvent,
    }
    if (mapped.toolName) {
      body.tool_name = mapped.toolName
      body.name = mapped.toolName
    }
    await fetch('http://127.0.0.1:' + CATRACE_PORT + '/state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch (error) {
    // sidecar 未运行时静默；不影响 OpenCode 自身。
  }
}

function catraceV1Hooks(ctx) {
  const ctxCwd = catraceFirst(ctx && ctx.directory, ctx && ctx.worktree)
  return {
    event: async ({ event }) => { await catraceEmit(event, ctxCwd) },
  }
}

// V2 要求 default export 是带 id 与 setup()/effect() 的对象。
const catraceDefinition = {
  id: 'catrace-agent-notify',
  setup(ctx) {
    const ctxCwd = catraceFirst(ctx && ctx.location && ctx.location.directory)
    const controller = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
          await catraceEmit(event, ctxCwd)
        }
      } catch (error) {
        // 订阅被中止或读取失败时静默退出。
      }
    })()
    return () => controller.abort()
  },
  // 新版 V1（>=1.18.29）读取 default export 的 server()。
  async server(ctx) {
    return catraceV1Hooks(ctx)
  },
}

export default catraceDefinition

// 经典 V1 需要命名导出的 plugin 函数。
export const CatraceNotifyHook = async (ctx) => catraceV1Hooks(ctx)
`
}

export function installOpenCode() {
  const pluginPath = opencodePluginPath()
  try {
    fs.mkdirSync(path.dirname(pluginPath), { recursive: true })
    if (fs.existsSync(pluginPath)) {
      const current = fs.readFileSync(pluginPath, 'utf8')
      if (!current.includes(OPENCODE_MARKER)) {
        throw new Error(`目标文件已存在且不是 Catrace 管理的文件，已跳过：${pluginPath}`)
      }
      if (current !== buildOpenCodePluginSource()) {
        fs.writeFileSync(`${pluginPath}.catrace.bak`, current, 'utf8')
      }
    }
    const tmp = `${pluginPath}.catrace.tmp`
    fs.writeFileSync(tmp, buildOpenCodePluginSource(), { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(tmp, pluginPath)
    return { ok: true, agent: 'opencode', path: pluginPath }
  } catch (error) {
    throw new Error(`安装 OpenCode 插件失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

export function uninstallOpenCode() {
  const pluginPath = opencodePluginPath()
  if (!fs.existsSync(pluginPath)) return { removed: 0 }
  const current = fs.readFileSync(pluginPath, 'utf8')
  if (!current.includes(OPENCODE_MARKER)) return { removed: 0 }
  fs.unlinkSync(pluginPath)
  return { removed: 1 }
}

export function opencodeStatus() {
  const dir = opencodeConfigDir()
  const pluginPath = opencodePluginPath()
  let detected = false
  let installed = false
  let error = ''
  try {
    detected = !!process.env.OPENCODE_CONFIG_DIR || fs.existsSync(dir) || fs.existsSync(path.join(home(), '.opencode'))
    if (fs.existsSync(pluginPath)) {
      installed = fs.readFileSync(pluginPath, 'utf8').includes(OPENCODE_MARKER)
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught)
  }
  return { detected, installed, dir, pluginPath, error }
}
