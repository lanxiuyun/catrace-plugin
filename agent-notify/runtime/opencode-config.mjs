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

/** Windows PowerShell 探针：判断当前前台窗口是否属于任意 OpenCode TUI 所在终端。 */
export function buildOpencodeForegroundScript() {
  return String.raw`
$source = @'
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class CatraceOpencodeForeground {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);
  [DllImport("kernel32.dll")] public static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll")] public static extern bool FreeConsole();
  [DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();

  public static uint ForegroundProcessId(IntPtr hWnd) {
    uint pid;
    GetWindowThreadProcessId(hWnd, out pid);
    return pid;
  }

  public static string WindowTitle(IntPtr hWnd) {
    var text = new StringBuilder(512);
    GetWindowText(hWnd, text, text.Capacity);
    return text.ToString();
  }

  public static IntPtr ConsoleWindow(uint pid) {
    FreeConsole();
    if (!AttachConsole(pid)) return IntPtr.Zero;
    IntPtr hWnd = GetConsoleWindow();
    FreeConsole();
    return hWnd;
  }
}
'@

$result = $false
try {
  Add-Type $source -ErrorAction Stop
  $foreground = [CatraceOpencodeForeground]::GetForegroundWindow()
  if ($foreground -ne [IntPtr]::Zero) {
    $foregroundPid = [int][CatraceOpencodeForeground]::ForegroundProcessId($foreground)
    $rows = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine -ErrorAction SilentlyContinue)
    $parents = @{}
    foreach ($row in $rows) {
      $parents[[int]$row.ProcessId] = [int]$row.ParentProcessId
    }
    $tuiCount = 0
    $belongsToOpencode = $false
    foreach ($row in $rows) {
      if ([string]$row.Name -notmatch '(^|[\\/])opencode\.exe$') { continue }
      if ([string]$row.CommandLine -match '\bserve\b') { continue }
      $tuiCount++
      $chain = New-Object System.Collections.Generic.List[int]
      $seen = @{}
      $current = [int]$row.ProcessId
      while ($current -gt 1 -and -not $seen.ContainsKey($current) -and $chain.Count -lt 20) {
        $seen[$current] = $true
        $chain.Add($current)
        if ($parents.ContainsKey($current)) { $current = [int]$parents[$current] } else { $current = 0 }
      }
      if ($chain -contains $foregroundPid) {
        $belongsToOpencode = $true
      }
      foreach ($member in $chain) {
        $consoleWindow = [CatraceOpencodeForeground]::ConsoleWindow([uint32]$member)
        if ($consoleWindow -ne [IntPtr]::Zero -and $consoleWindow -eq $foreground) {
          $belongsToOpencode = $true
        }
      }
    }
    if ($belongsToOpencode) {
      $sessionTitle = [string]$env:CATRACE_FOREGROUND_TITLE
      if (-not $sessionTitle) {
        $result = ($tuiCount -le 1)
      } else {
        $tabTitle = ''
        try {
          Add-Type -AssemblyName UIAutomationClient -ErrorAction Stop
          Add-Type -AssemblyName UIAutomationTypes -ErrorAction Stop
          $root = [System.Windows.Automation.AutomationElement]::FromHandle($foreground)
          $tabCondition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::TabItem)
          $tabs = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $tabCondition)
          foreach ($tab in $tabs) {
            try {
              $selection = $tab.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
              if ($selection.Current.IsSelected) {
                $tabTitle = [string]$tab.Current.Name
                break
              }
            } catch {}
          }
        } catch {}
        if ($tabTitle) {
          $result = $tabTitle.IndexOf($sessionTitle, [StringComparison]::OrdinalIgnoreCase) -ge 0
        } else {
          $windowTitle = [CatraceOpencodeForeground]::WindowTitle($foreground)
          $result = [bool]($windowTitle -and $windowTitle.IndexOf($sessionTitle, [StringComparison]::OrdinalIgnoreCase) -ge 0)
        }
      }
    }
  }
} catch {
  $result = $false
}
if ($result) { '{"foreground":true}' } else { '{"foreground":false}' }
`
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
const CATRACE_FOREGROUND_SCRIPT = ${JSON.stringify(buildOpencodeForegroundScript())}
const CATRACE_CHILD_SILENT = new Set(['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure'])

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

// OpenCode V2 的后台子代理是独立 child session（session.created 带 parentID）。
// 子会话完成会唤醒父会话再跑一轮，父会话也会在等待期间先发一次 execution.succeeded。
const catraceLineage = globalThis.__catraceOpencodeLineage || (globalThis.__catraceOpencodeLineage = {
  children: new Map(),
  runningChildren: new Map(),
})
const catraceSessions = globalThis.__catraceOpencodeSessions || (globalThis.__catraceOpencodeSessions = new Map())
const catraceDeferred = globalThis.__catraceOpencodeDeferred || (globalThis.__catraceOpencodeDeferred = new Map())
const catraceResolvers = globalThis.__catraceOpencodeResolvers || (globalThis.__catraceOpencodeResolvers = [])
const catraceLookups = globalThis.__catraceOpencodeLookups || (globalThis.__catraceOpencodeLookups = new Map())

function catraceAddResolver(resolver) {
  catraceResolvers.push(resolver)
  return () => {
    const index = catraceResolvers.indexOf(resolver)
    if (index >= 0) catraceResolvers.splice(index, 1)
  }
}

function catraceApplySessionInfo(sessionID, info) {
  if (!sessionID || !info || typeof info !== 'object') return catraceSessions.get(sessionID) || {}
  const meta = catraceSessions.get(sessionID) || {}
  const location = info.location && typeof info.location === 'object' ? info.location : {}
  const title = catraceFirst(info.title)
  const cwd = catraceFirst(location.directory, info.directory)
  const parentID = catraceFirst(info.parentID)
  if (title) meta.title = title
  if (cwd) meta.cwd = cwd
  if (parentID) {
    catraceLineage.children.set(sessionID, parentID)
    catraceTrimMap(catraceLineage.children)
  }
  meta.verified = true
  catraceSessions.set(sessionID, meta)
  catraceTrimMap(catraceSessions)
  return meta
}

function catraceScheduleLookup(sessionID) {
  if (!sessionID || !catraceResolvers.length) return
  const meta = catraceSessions.get(sessionID)
  if (meta && meta.verified) return
  if (catraceLookups.has(sessionID)) return
  const resolvers = catraceResolvers.slice()
  const task = new Promise((resolve) => {
    let remaining = resolvers.length
    const finish = (info) => {
      if (info) catraceApplySessionInfo(sessionID, info)
      resolve(info || null)
    }
    for (const resolver of resolvers) {
      Promise.resolve()
        .then(() => resolver(sessionID))
        .then((info) => {
          if (info) finish(info)
          else if (--remaining === 0) finish(null)
        })
        .catch(() => {
          if (--remaining === 0) finish(null)
        })
    }
  }).catch(() => {}).finally(() => catraceLookups.delete(sessionID))
  catraceLookups.set(sessionID, task)
}

function catracePreloadSessions(ctx, directory) {
  if (!ctx || !ctx.session || typeof ctx.session.list !== 'function') return
  void (async () => {
    try {
      let cursor
      for (let page = 0; page < 5; page++) {
        const input = { limit: 200 }
        if (directory) input.directory = directory
        if (cursor) input.cursor = cursor
        const result = await ctx.session.list(input)
        const rows = result && Array.isArray(result.data) ? result.data : Array.isArray(result) ? result : []
        for (const info of rows) {
          if (info && info.id) catraceApplySessionInfo(info.id, info)
        }
        const next = result && result.cursor && result.cursor.next
        if (!next) break
        cursor = next
      }
    } catch {
      // 预加载失败时由事件里的 session.created / location 继续补全。
    }
  })()
}

function catraceRememberSession(type, props, rawEvent, sessionID) {
  if (!sessionID) return {}
  const info = props.info && typeof props.info === 'object' ? props.info : {}
  const session = props.session && typeof props.session === 'object' ? props.session : {}
  if (type === 'session.deleted') {
    catraceSessions.delete(sessionID)
    return {}
  }
  const isSessionEvent = type === 'session.created' || type === 'session.updated' || type === 'session.renamed'
  const meta = catraceSessions.get(sessionID) || {}
  let changed = false
  if (isSessionEvent) {
    const title = catraceFirst(props.title, session.title, info.title)
    if (title) { meta.title = title; changed = true }
  }
  const eventCwd = catraceFirst(
    (type === 'session.created' || type === 'session.updated' || type === 'session.renamed') &&
      catraceFirst(props.cwd, props.directory, props.worktree),
    props.location && props.location.directory,
    info.location && info.location.directory,
    rawEvent && rawEvent.location && rawEvent.location.directory,
    rawEvent && rawEvent.event && rawEvent.event.location && rawEvent.event.location.directory,
  )
  // 目录按会话缓存：session.created/updated 更新；其他事件（含后台唤醒）只在缺失时补，
  // 不让多插件实例各自的 ctx.location 或无 location 的唤醒事件把会话目录改错。
  if (eventCwd && (!meta.cwd || type === 'session.created' || type === 'session.updated')) {
    meta.cwd = eventCwd
    changed = true
  }
  if (changed) {
    catraceSessions.set(sessionID, meta)
    catraceTrimMap(catraceSessions)
  }
  return meta
}

function catraceTrimMap(map, max = 1024) {
  while (map.size > max) {
    const first = map.keys().next()
    if (first.done) break
    map.delete(first.value)
  }
}

function catraceClearDeferred(sessionID) {
  const entry = sessionID ? catraceDeferred.get(sessionID) : null
  if (!entry) return
  if (entry.timer) clearTimeout(entry.timer)
  catraceDeferred.delete(sessionID)
}

function catraceArmDeferred(sessionID) {
  const entry = sessionID ? catraceDeferred.get(sessionID) : null
  if (!entry || entry.timer || catraceHasRunningChild(sessionID)) return
  entry.timer = setTimeout(() => { void catraceFlushDeferred(sessionID) }, 5000)
}

async function catraceFlushDeferred(sessionID) {
  const entry = catraceDeferred.get(sessionID)
  if (!entry) return
  catraceDeferred.delete(sessionID)
  if (!entry.body) return
  try {
    if (await catraceOpencodeForeground({ title: entry.title || '' })) return
    entry.body.timestamp = new Date().toISOString()
    if (catraceDuplicate(entry.body.sessionId + ':' + entry.body.event)) return
    await fetch('http://127.0.0.1:' + CATRACE_PORT + '/state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(entry.body),
    })
  } catch {
    // sidecar 未运行时静默。
  }
}

function catraceScheduleDeferred(body, title) {
  const sessionID = body.sessionId
  catraceClearDeferred(sessionID)
  const entry = { body, title, timer: null }
  catraceDeferred.set(sessionID, entry)
  while (catraceDeferred.size > 512) {
    const first = catraceDeferred.keys().next()
    if (first.done) break
    catraceClearDeferred(first.value)
  }
  catraceArmDeferred(sessionID)
}

function catraceEventType(rawEvent) {
  return rawEvent && (rawEvent.type || (rawEvent.event && rawEvent.event.type)) || ''
}

function catraceEventProps(rawEvent) {
  return rawEvent && (
    rawEvent.data || rawEvent.properties ||
    (rawEvent.event && (rawEvent.event.data || rawEvent.event.properties)) ||
    rawEvent
  ) || {}
}

function catraceTrackSession(type, rawProps) {
  const props = rawProps && typeof rawProps === 'object' ? rawProps : {}
  const info = props.info && typeof props.info === 'object' ? props.info : {}
  const session = props.session && typeof props.session === 'object' ? props.session : {}
  const form = props.form && typeof props.form === 'object' ? props.form : {}
  let sessionID = catraceFirst(props.sessionID, props.sessionId, session.sessionID, session.id, info.sessionID, form.sessionID)
  if (!sessionID && (type === 'session.created' || type === 'session.updated' || type === 'session.deleted')) {
    sessionID = catraceFirst(info.id)
  }
  const parentID = catraceFirst(
    props.parentID, props.parentId,
    session.parentID, session.parentId,
    info.parentID, info.parentId,
  )
  if (sessionID && parentID) {
    catraceLineage.children.set(sessionID, parentID)
    catraceTrimMap(catraceLineage.children)
  }
  if (type === 'session.deleted' && sessionID) {
    catraceLineage.children.delete(sessionID)
    catraceLineage.runningChildren.delete(sessionID)
    for (const [child, parent] of [...catraceLineage.children]) {
      if (parent === sessionID) catraceLineage.children.delete(child)
    }
    for (const [child, parent] of [...catraceLineage.runningChildren]) {
      if (parent === sessionID) catraceLineage.runningChildren.delete(child)
    }
  }
  const status = typeof props.status === 'string'
    ? props.status
    : (props.status && typeof props.status === 'object' ? catraceFirst(props.status.type, props.status.status) : '')
  if (type === 'session.execution.started' || (type === 'session.status' && status === 'busy')) {
    const parent = sessionID ? catraceLineage.children.get(sessionID) : ''
    if (parent) {
      catraceLineage.runningChildren.set(sessionID, parent)
      catraceTrimMap(catraceLineage.runningChildren)
    }
  }
  if ((type === 'session.execution.succeeded' || type === 'session.execution.failed' ||
       type === 'session.execution.interrupted' || type === 'session.idle' || type === 'session.error') && sessionID) {
    const parent = catraceLineage.runningChildren.get(sessionID) || ''
    catraceLineage.runningChildren.delete(sessionID)
    if (parent && !catraceHasRunningChild(parent)) catraceArmDeferred(parent)
  }
  return {
    sessionID,
    parentID,
    isChild: !!((sessionID && catraceLineage.children.has(sessionID)) || parentID),
  }
}

function catraceHasRunningChild(sessionID) {
  if (!sessionID) return false
  for (const parent of catraceLineage.runningChildren.values()) {
    if (parent === sessionID) return true
  }
  return false
}

let catraceChildProcess = null
async function catraceExec(file, args, timeout = 2500) {
  try {
    if (!catraceChildProcess) catraceChildProcess = await import('node:child_process')
    return await new Promise((resolve) => {
      try {
        catraceChildProcess.execFile(file, args, { timeout, windowsHide: true, encoding: 'utf8' }, (error, stdout) => {
          resolve(error ? '' : String(stdout || ''))
        })
      } catch {
        resolve('')
      }
    })
  } catch {
    return ''
  }
}

function catraceBaseName(value) {
  const text = String(value || '').trim()
  const slash = Math.max(text.lastIndexOf('/'), text.lastIndexOf(String.fromCharCode(92)))
  return slash >= 0 ? text.slice(slash + 1) : text
}

function catraceUnixTuiState(text) {
  const rows = []
  for (const line of String(text || '').split(/\\r?\\n/)) {
    const match = /^\\s*(\\d+)\\s+(\\d+)\\s+(\\S+)\\s*(.*)$/.exec(line)
    if (!match) continue
    const pid = Number(match[1])
    if (!pid || pid <= 1) continue
    rows.push({ p: pid, q: Number(match[2]) || 0, n: match[3] || '', c: match[4] || '' })
  }
  const parents = new Map(rows.map((row) => [row.p, row.q]))
  const chains = []
  let tuiCount = 0
  for (const row of rows) {
    const name = catraceBaseName(row.n).toLowerCase()
    if (name !== 'opencode' && name !== 'opencode.exe') continue
    if (/(^|\\s)serve(\\s|$)/i.test(row.c)) continue
    tuiCount++
    const chain = []
    const seen = new Set()
    let pid = row.p
    while (pid > 1 && !seen.has(pid) && chain.length < 20) {
      seen.add(pid)
      chain.push(pid)
      pid = parents.get(pid) || 0
    }
    chains.push(chain)
  }
  return { rows, chains, tuiCount }
}

function catraceForegroundMatches(title, windowTitle, tuiCount) {
  if (!title) return tuiCount <= 1
  if (!windowTitle) return false
  return String(windowTitle).toLowerCase().indexOf(String(title).toLowerCase()) >= 0
}

async function catraceDarwinForeground(title) {
  const state = catraceUnixTuiState(await catraceExec('ps', ['-axo', 'pid=,ppid=,comm=,args='], 2500))
  if (!state.chains.length) return false
  let fgPid = 0
  const frontPid = await catraceExec('osascript', ['-e', 'tell application "System Events" to get unix id of first application process whose frontmost is true'], 2500)
  const pidMatch = /(\\d+)/.exec(frontPid)
  if (pidMatch) fgPid = Number(pidMatch[1])
  if (!fgPid) {
    const asn = (await catraceExec('lsappinfo', ['front'], 1200)).trim()
    if (asn) {
      const info = await catraceExec('lsappinfo', ['info', '-only', 'pid', asn], 1200)
      const lsMatch = /"?pid"?\\s*=\\s*(\\d+)/i.exec(info) || /(\\d+)/.exec(info)
      if (lsMatch) fgPid = Number(lsMatch[1])
    }
  }
  if (!fgPid || !state.chains.some((chain) => chain.indexOf(fgPid) >= 0)) return false
  if (!title) return state.tuiCount <= 1
  const frontRow = state.rows.find((row) => row.p === fgPid)
  const appName = frontRow ? catraceBaseName(frontRow.n) : ''
  let windowTitle = ''
  if (/^Terminal$/i.test(appName)) {
    windowTitle = await catraceExec('osascript', ['-e', 'tell application "Terminal" to get (custom title of selected tab of front window) & linefeed & (name of selected tab of front window)'], 2500)
  } else if (/^iTerm/i.test(appName)) {
    windowTitle = await catraceExec('osascript', ['-e', 'tell application "iTerm2" to get name of current session of current window'], 2500)
  }
  if (!String(windowTitle || '').trim()) {
    windowTitle = await catraceExec('osascript', ['-e', 'tell application "System Events" to get name of front window of (first application process whose frontmost is true)'], 2000)
  }
  return catraceForegroundMatches(title, String(windowTitle || '').trim(), state.tuiCount)
}

async function catraceLinuxForeground(title) {
  if (!process.env.DISPLAY) return false
  const state = catraceUnixTuiState(await catraceExec('ps', ['-axo', 'pid=,ppid=,comm=,args='], 2500))
  if (!state.chains.length) return false
  let fgPid = 0
  let windowTitle = ''
  const active = (await catraceExec('xdotool', ['getactivewindow'], 1200)).trim()
  if (active) {
    const pidOut = await catraceExec('xdotool', ['getwindowpid', active], 1200)
    const match = /(\\d+)/.exec(pidOut)
    if (match) fgPid = Number(match[1])
    windowTitle = (await catraceExec('xdotool', ['getwindowname', active], 1200)).trim()
  }
  if (!fgPid) {
    const root = await catraceExec('xprop', ['-root', '_NET_ACTIVE_WINDOW'], 1200)
    const win = /_NET_ACTIVE_WINDOW\\(WINDOW\\): window id # (0x[0-9a-fA-F]+)/.exec(root)
    if (win) {
      const props = await catraceExec('xprop', ['-id', win[1], '_NET_WM_PID', 'WM_NAME', '_NET_WM_NAME'], 1200)
      const pidMatch = /_NET_WM_PID[^=]*=\\s*(\\d+)/.exec(props)
      if (pidMatch) fgPid = Number(pidMatch[1])
      const titleMatch = /(?:^|\\n)(?:_NET_WM_NAME|WM_NAME)[^=]*=\\s*"(.*)"/.exec(props)
      if (titleMatch) windowTitle = titleMatch[1]
    }
  }
  if (!fgPid || !state.chains.some((chain) => chain.indexOf(fgPid) >= 0)) return false
  return catraceForegroundMatches(title, windowTitle, state.tuiCount)
}

async function catraceOpencodeForeground({ title = '' } = {}) {
  try {
    if (typeof globalThis.__catraceOpencodeForegroundOverride === 'function') {
      return (await globalThis.__catraceOpencodeForegroundOverride({ title })) === true
    }
    if (process.platform === 'darwin') return await catraceDarwinForeground(title)
    if (process.platform === 'linux') return await catraceLinuxForeground(title)
    if (process.platform !== 'win32') return false
    const { execFile } = await import('node:child_process')
    return await new Promise((resolve) => {
      try {
        execFile(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', CATRACE_FOREGROUND_SCRIPT],
          {
            timeout: 3500,
            windowsHide: true,
            encoding: 'utf8',
            env: { ...process.env, CATRACE_FOREGROUND_TITLE: title || '' },
          },
          (error, stdout) => {
            if (error) { resolve(false); return }
            const line = String(stdout || '').trim().split(/\\r?\\n/).filter(Boolean).pop()
            if (!line) { resolve(false); return }
            try { resolve(JSON.parse(line).foreground === true) } catch { resolve(false) }
          },
        )
      } catch {
        resolve(false)
      }
    })
  } catch {
    return false
  }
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
    const type = catraceEventType(rawEvent)
    // V2 事件把字段放在 data；V1 事件/事件 hook 放在 properties。
    const props = catraceEventProps(rawEvent)
    const lineage = catraceTrackSession(type, props)
    let meta = catraceRememberSession(type, props, rawEvent, lineage.sessionID)
    const mapped = catraceMap(type, props)
    if (!mapped) return
    if (lineage.isChild && CATRACE_CHILD_SILENT.has(mapped.event)) return
    if (lineage.sessionID && !lineage.isChild &&
        (type === 'session.execution.started' || type === 'session.execution.succeeded' ||
         type === 'session.execution.failed' || type === 'session.execution.interrupted')) {
      catraceClearDeferred(lineage.sessionID)
    }
    const eventCwd = catraceFirst(
      rawEvent && rawEvent.location && rawEvent.location.directory,
      rawEvent && rawEvent.event && rawEvent.event.location && rawEvent.event.location.directory,
    )
    const title = catraceFirst(mapped.title, meta.title)
    if (mapped.event === 'Stop' && !lineage.isChild && catraceHasRunningChild(lineage.sessionID)) {
      const cwd = catraceFirst(meta.cwd, mapped.cwd, eventCwd, ctxCwd)
      const sessionId = catraceSessionId(mapped.sessionID, cwd)
      catraceScheduleDeferred({
        agentId: 'opencode',
        event: 'Stop',
        sessionId,
        cwd,
        sessionTitle: title,
        prompt: mapped.message || '',
        timestamp: new Date().toISOString(),
        raw: rawEvent,
      }, title)
      return
    }
    if (lineage.sessionID && !meta.verified) catraceScheduleLookup(lineage.sessionID)
    if (await catraceOpencodeForeground({ title })) return
    const cwd = catraceFirst(meta.cwd, mapped.cwd, eventCwd, ctxCwd)
    const sessionId = catraceSessionId(mapped.sessionID, cwd)
    if (catraceDuplicate(sessionId + ':' + mapped.event)) return

    const body = {
      agentId: 'opencode',
      event: mapped.event,
      sessionId,
      cwd,
      sessionTitle: title,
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
  if (ctx && ctx.client && ctx.client.session && typeof ctx.client.session.get === 'function') {
    catraceAddResolver(async (sessionID) => {
      let response
      try {
        response = await ctx.client.session.get({ path: { id: sessionID } })
      } catch {
        response = await ctx.client.session.get({ sessionID })
      }
      const info = response && (response.data || response)
      return info && typeof info === 'object' ? info : null
    })
  }
  return {
    event: async ({ event }) => { await catraceEmit(event, ctxCwd) },
  }
}

// V2 要求 default export 是带 id 与 setup()/effect() 的对象。
const catraceDefinition = {
  id: 'catrace-agent-notify',
  setup(ctx) {
    const ctxCwd = catraceFirst(ctx && ctx.location && ctx.location.directory)
    const removeResolver = ctx && ctx.session && typeof ctx.session.get === 'function'
      ? catraceAddResolver(async (sessionID) => {
          const info = await ctx.session.get({ sessionID })
          const value = info && info.data && typeof info.data === 'object' ? info.data : info
          return value && typeof value === 'object' ? value : null
        })
      : () => {}
    catracePreloadSessions(ctx, ctxCwd)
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
    return () => {
      controller.abort()
      removeResolver()
    }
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
